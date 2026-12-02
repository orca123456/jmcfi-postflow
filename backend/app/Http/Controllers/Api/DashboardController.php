<?php

namespace App\Http\Controllers\Api;

use App\Http\Controllers\Controller;
use App\Models\PostRequest;
use App\Models\User;
use Illuminate\Http\Request;
use Illuminate\Http\JsonResponse;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\Schema;
use Illuminate\Support\Facades\Storage;

class DashboardController extends Controller
{
    /**
     * Dashboard Initial Data
     * Consolidates stats, recent activity, and posts into one endpoint to bypass single-threaded bottleneck.
     */
    public function getInitData(Request $request): JsonResponse
    {
        try {
            return $this->getFastInitData($request);
        } catch (\Throwable $e) {
            logger()->warning('Fast dashboard init failed; using stable fallback. ' . $e->getMessage());

            $stats = $this->getStats($request)->getData(true)['data'] ?? [];
            $activities = $this->getRecentActivity($request)->getData(true) ?? [];
            $postController = app(\App\Http\Controllers\Api\PostRequestController::class);

            $request->merge(['per_page' => 15]);
            $postsData = $postController->index($request)->getData(true);

            $departments = \App\Models\Department::whereRaw('"is_active" IS TRUE')
                ->where('display_name', 'LIKE', 'College%')
                ->pluck('display_name');

            $payload = [
                'success' => true,
                'init_mode' => 'fallback',
                'stats' => $stats,
                'activities' => $activities,
                'posts' => $postsData,
                'departments' => $departments,
            ];

            if ($request->boolean('debug_dashboard')) {
                $payload['fallback_error'] = $e->getMessage();
            }

            return response()->json($payload);
        }
    }

    private function getFastInitData(Request $request): JsonResponse
    {
        $user = $request->user();
        $category = $user->roleCategory();
        $role = $user->workflowRole();
        $baseQuery = $this->scopedPostQuery($user, $category, $role);

        $posts = (clone $baseQuery)
            ->select([
                'id',
                'title',
                'slug',
                'caption_narrative',
                'category_id',
                'other_category_name',
                'department_id',
                'requestor_id',
                'program_head_id',
                'status',
                'routing_type',
                'imc_branding_checklist',
                'target_platforms',
                'preferred_schedule_at',
                'published_at',
                'rejection_reason',
                'revision_notes',
                'revision_count',
                'created_at',
                'updated_at',
            ])
            ->with([
                'category:id,name,slug,color,icon',
                'department:id,first_name,middle_name,last_name,email,department',
                'requestor:id,first_name,middle_name,last_name,email,department,program_head_id',
                'media:id,post_request_id,type,original_name,file_path,mime_type,file_size,is_featured,sort_order',
                'approvalWorkflows:id,post_request_id,stage,approver_id,action,remarks,acted_at,stage_order',
                'approvalWorkflows.approver:id,first_name,middle_name,last_name,email',
                'publishingRecords:id,post_request_id,platform,status,external_post_id,external_url,error_message,published_at',
            ])
            ->orderByDesc('updated_at')
            ->limit(15)
            ->get();

        $stats = [];
        if ($category === 'admin') {
            $stats = Cache::remember('dashboard_stats_user_' . $user->id, 60, function () use ($baseQuery, $category, $role) {
                return $this->buildStats($baseQuery, $category, $role);
            });
        } elseif ($category === 'approver') {
            // Count the whole visible queue, including requests beyond the 15-row preview.
            // Keep approvals current when the dashboard polls after a review action.
            $stats = $this->buildStats($baseQuery, $category, $role);
        }

        $departments = collect();
        if ($category === 'admin' || in_array($role, ['vice_president', 'imc_qa_checker'], true)) {
            $departments = Cache::remember('dashboard_college_departments', 60, function () {
                return \App\Models\Department::whereRaw('"is_active" IS TRUE')
                    ->where('display_name', 'LIKE', 'College%')
                    ->orderBy('display_name')
                    ->pluck('display_name');
            });
        }

        return response()->json([
            'success' => true,
            'init_mode' => 'fast',
            'stats' => $stats,
            'activities' => $category === 'admin' ? $this->buildActivities($posts) : [],
            'posts' => [
                'data' => $posts->map(fn (PostRequest $post) => $this->postSummary($post, $request)),
                'meta' => [
                    'current_page' => 1,
                    'last_page' => 1,
                    'per_page' => 15,
                    'total' => $posts->count(),
                ],
            ],
            'departments' => $departments,
        ]);
    }

    private function scopedPostQuery(User $user, string $category, ?string $role): \Illuminate\Database\Eloquent\Builder
    {
        $query = PostRequest::query();

        if ($category === 'requestor') {
            return $query->where('requestor_id', $user->id);
        }

        if ($category !== 'approver') {
            return $query;
        }

        // Direct to IMC requests must only show in IMC QA
        if ($role !== 'imc_qa_checker') {
            $query->where(function ($q) {
                $q->whereNull('routing_type')
                  ->orWhere('routing_type', '!=', PostRequest::ROUTING_DIRECT_IMC);
            });
        }

        if ($role === 'vice_president') {
            return $query->whereNotIn('status', [
                PostRequest::STATUS_DRAFT,
                PostRequest::STATUS_PENDING_OFFICE_HEAD,
            ])->where(function ($q) {
                $q->whereNotIn('status', [
                    PostRequest::STATUS_REJECTED,
                    PostRequest::STATUS_RETURNED_FOR_REVISION,
                ])->orWhereHas('approvalWorkflows', function ($w) {
                    $w->whereIn('action', ['rejected', 'returned_for_revision'])
                        ->whereIn('stage', ['vice_president', 'imc_qa']);
                });
            });
        }

        if ($role === 'imc_qa_checker') {
            return $query->whereIn('status', [
                PostRequest::STATUS_PENDING_IMC_QA,
                PostRequest::STATUS_APPROVED,
                PostRequest::STATUS_SCHEDULED,
                PostRequest::STATUS_PUBLISHING,
                PostRequest::STATUS_PUBLISHED,
                PostRequest::STATUS_PARTIALLY_PUBLISHED,
                PostRequest::STATUS_PUBLISH_FAILED,
                PostRequest::STATUS_REJECTED,
                PostRequest::STATUS_RETURNED_FOR_REVISION,
            ])->where(function ($q) {
                $q->whereNotIn('status', [
                    PostRequest::STATUS_REJECTED,
                    PostRequest::STATUS_RETURNED_FOR_REVISION,
                ])->orWhereHas('approvalWorkflows', function ($w) {
                    $w->whereIn('action', ['rejected', 'returned_for_revision'])
                        ->where('stage', 'imc_qa');
                });
            });
        }

        // Office head (Department / Program Head)
        $userPhId = $user->getEffectiveProgramHeadId();

        return $query->where('status', '!=', PostRequest::STATUS_DRAFT)
            ->where(function ($q) use ($user, $userPhId) {
                if ($userPhId) {
                    $q->where('program_head_id', $userPhId)
                      ->orWhereHas('requestor', fn($rq) => $rq->where('program_head_id', $userPhId))
                      ->orWhereHas('approvalWorkflows', fn($w) => $w->where('approver_id', $user->id));
                } else {
                    $q->whereHas('requestor', fn($rq) => $rq->where('department', $user->department))
                      ->orWhereHas('approvalWorkflows', fn($w) => $w->where('approver_id', $user->id));
                }
            });
    }

    private function buildStats(\Illuminate\Database\Eloquent\Builder $query, string $category, ?string $role): array
    {
        $counts = (clone $query)
            ->selectRaw('status, COUNT(*) as count')
            ->groupBy('status')
            ->pluck('count', 'status')
            ->toArray();

        $pendingOfficeHead = $counts[PostRequest::STATUS_PENDING_OFFICE_HEAD] ?? 0;
        $pendingVP = $counts[PostRequest::STATUS_PENDING_VICE_PRESIDENT] ?? 0;
        $pendingImcQa = $counts[PostRequest::STATUS_PENDING_IMC_QA] ?? 0;
        $pendingPresident = $counts[PostRequest::STATUS_PENDING_PRESIDENT] ?? 0;

        $pendingReview = $pendingOfficeHead + $pendingVP + $pendingPresident + $pendingImcQa;
        if ($category === 'approver') {
            $pendingReview = match ($role) {
                'vice_president' => $pendingVP,
                'imc_qa_checker' => $pendingImcQa,
                default => $pendingOfficeHead,
            };
        }

        return [
            'total_users' => $category === 'admin' ? User::count() : 0,
            'total_submissions' => array_sum($counts),
            'total' => array_sum($counts),
            'draft' => $counts[PostRequest::STATUS_DRAFT] ?? 0,
            'pending_review' => $pendingReview,
            'pending' => $pendingReview,
            'approved_posts' => $counts[PostRequest::STATUS_APPROVED] ?? 0,
            'approved' => $counts[PostRequest::STATUS_APPROVED] ?? 0,
            'rejected' => $counts[PostRequest::STATUS_REJECTED] ?? 0,
            'returned_revision' => $counts[PostRequest::STATUS_RETURNED_FOR_REVISION] ?? 0,
            'returned_for_revision' => $counts[PostRequest::STATUS_RETURNED_FOR_REVISION] ?? 0,
            'scheduled' => $counts[PostRequest::STATUS_SCHEDULED] ?? 0,
            'published_posts' => $counts[PostRequest::STATUS_PUBLISHED] ?? 0,
            'published' => $counts[PostRequest::STATUS_PUBLISHED] ?? 0,
        ];
    }

    private function buildActivities(\Illuminate\Support\Collection $posts): \Illuminate\Support\Collection
    {
        return $posts->take(10)->map(function (PostRequest $post) {
            $requestorName = $post->requestor
                ? trim(($post->requestor->first_name ?? '') . ' ' . ($post->requestor->last_name ?? ''))
                : 'Unknown User';
            $initials = $post->requestor
                ? strtoupper(substr($post->requestor->first_name ?? 'U', 0, 1) . substr($post->requestor->last_name ?? 'N', 0, 1))
                : 'UN';

            return [
                'id' => $post->id,
                'userInitials' => $initials,
                'userName' => $requestorName,
                'action' => match ($post->status) {
                    PostRequest::STATUS_PUBLISHED => 'published a post',
                    PostRequest::STATUS_APPROVED => 'approved a submission for',
                    PostRequest::STATUS_PENDING_OFFICE_HEAD => 'submitted for department head review',
                    PostRequest::STATUS_PENDING_VICE_PRESIDENT => 'forwarded to vice president for',
                    PostRequest::STATUS_PENDING_IMC_QA => 'submitted for Integrated Marketing Communications review for',
                    PostRequest::STATUS_REJECTED => 'rejected a submission for',
                    PostRequest::STATUS_RETURNED_FOR_REVISION => 'requested revision for',
                    default => 'updated',
                },
                'target' => $post->title,
                'time' => $post->updated_at?->diffForHumans() ?? 'recently',
                'platform' => 'Status: ' . (PostRequest::statuses()[$post->status] ?? $post->status),
            ];
        });
    }

    private function postSummary(PostRequest $post, Request $request): array
    {
        $statusLabels = PostRequest::statuses();
        $currentStage = $post->approvalWorkflows
            ->where('action', 'pending')
            ->sortBy('stage_order')
            ->first();

        return [
            'id' => $post->id,
            'title' => $post->title,
            'slug' => $post->slug,
            'caption_narrative' => $post->caption_narrative,
            'submitted_materials' => $post->submittedMaterialsForDisplay(),
            'other_category_name' => $post->other_category_name,
            'category' => $post->category ? [
                'id' => $post->category->id,
                'name' => ($post->other_category_name && in_array(strtolower(trim($post->category->name)), ['other', 'others'], true))
                    ? $post->other_category_name
                    : $post->category->name,
                'slug' => $post->category->slug,
                'color' => $post->category->color,
                'icon' => $post->category->icon,
            ] : ($post->other_category_name ? [
                'id' => null,
                'name' => $post->other_category_name,
                'slug' => 'others',
                'color' => '#64748B',
                'icon' => 'folder-outline',
            ] : null),
            'requestor' => $post->requestor ? [
                'id' => $post->requestor->id,
                'full_name' => $post->requestor->full_name,
                'email' => $post->requestor->email,
                'department' => $post->requestor->department,
            ] : null,
            'status' => $post->status,
            'routing_type' => $post->routing_type ?? 'standard',
            'status_label' => $statusLabels[$post->status] ?? $post->status,
            'target_platforms' => $post->target_platforms ?? [],
            'preferred_schedule_at' => $post->preferred_schedule_at?->toISOString(),
            'published_at' => $post->published_at?->toISOString(),
            'rejection_reason' => $post->rejection_reason,
            'revision_notes' => $post->revision_notes ?? [],
            'revision_count' => $post->revision_count,
            'media' => $post->media->map(fn ($media) => [
                'id' => $media->id,
                'type' => $media->type,
                'original_filename' => $media->original_name,
                'url' => $this->mediaUrl($media->file_path, $request),
                'mime_type' => $media->mime_type,
                'size' => $media->file_size,
                'formatted_size' => $media->formatted_size,
                'is_featured' => $media->is_featured,
                'sort_order' => $media->sort_order,
            ]),
            'approval_workflows' => $post->approvalWorkflows->map(fn ($workflow) => [
                'id' => $workflow->id,
                'stage' => $workflow->stage,
                'stage_label' => $workflow->stage_label,
                'action' => $workflow->action,
                'action_label' => $workflow->action_label,
                'approver' => $workflow->approver ? [
                    'id' => $workflow->approver->id,
                    'full_name' => $workflow->approver->full_name,
                    'email' => $workflow->approver->email,
                ] : null,
                'remarks' => $workflow->remarks,
                'acted_at' => $workflow->acted_at?->toISOString(),
                'stage_order' => $workflow->stage_order,
            ]),
            'publishing_records' => $post->publishingRecords->map(fn ($record) => [
                'id' => $record->id,
                'platform' => $record->platform,
                'status' => $record->status,
                'external_post_id' => $record->external_post_id,
                'external_url' => $record->external_url,
                'error_message' => $record->error_message,
                'published_at' => $record->published_at?->toISOString(),
            ]),
            'current_approval_stage' => $currentStage?->stage,
            'current_stage_label' => $currentStage ? (PostRequest::approvalStages()[$currentStage->stage] ?? $currentStage->stage) : null,
            'can_edit' => false,
            'can_approve' => $currentStage !== null,
            'created_at' => $post->created_at?->toISOString(),
            'updated_at' => $post->updated_at?->toISOString(),
        ];
    }

    private function mediaUrl(?string $path, Request $request): ?string
    {
        if (!$path) {
            return null;
        }

        $normalizedPath = str_replace('\\', '/', $path);
        $disk = config('filesystems.default');

        if (in_array($disk, ['s3', 'b2'], true)) {
            return Storage::disk($disk)->url($normalizedPath);
        }

        $hasFallbackFile = Schema::hasTable('post_media_files')
            && \App\Models\PostMedia::where('file_path', $normalizedPath)->whereHas('file')->exists();

        if (Storage::disk('public')->exists($normalizedPath) || $hasFallbackFile) {
            return asset('storage/' . $normalizedPath);
        }

        return null;
    }

    /**
     * Get dashboard stats — cached for 60 seconds.
     * Uses a single GROUP BY query instead of 8 separate COUNTs.
     */
    public function getStats(Request $request): JsonResponse
    {
        $user = $request->user();
        $category = $user->roleCategory();
        $role = $user->workflowRole();

        // Cache key is role-specific (different roles see different counts)
        $cacheKey = 'dashboard_stats_user_' . $user->id;

        $stats = Cache::remember($cacheKey, 60, function () use ($user, $category, $role) {
            $query = PostRequest::query();

            // Role-based filtering (mirroring PostRequestController visibility)
            if ($category === 'requestor') {
                $query->where('requestor_id', $user->id);
            } elseif ($category === 'approver') {
                if ($role !== 'imc_qa_checker') {
                    $query->where(function ($q) {
                        $q->whereNull('routing_type')
                          ->orWhere('routing_type', '!=', PostRequest::ROUTING_DIRECT_IMC);
                    });
                }
                if ($role === 'vice_president') {
                    $query->whereNotIn('status', ['draft']);
                } elseif ($role === 'imc_qa_checker') {
                    $query->whereIn('status', [
                        PostRequest::STATUS_PENDING_IMC_QA,
                        PostRequest::STATUS_APPROVED,
                        PostRequest::STATUS_SCHEDULED,
                        PostRequest::STATUS_PUBLISHING,
                        PostRequest::STATUS_PUBLISHED,
                        PostRequest::STATUS_PARTIALLY_PUBLISHED,
                PostRequest::STATUS_PUBLISH_FAILED,
                        PostRequest::STATUS_REJECTED,
                        PostRequest::STATUS_RETURNED_FOR_REVISION,
                    ]);
                } else { // office_head
                    $query->whereHas('requestor', function ($q) use ($user) {
                        $q->where('department', $user->department);
                    })->whereNotIn('status', ['draft']);
                }
            }

            // ── Single GROUP BY query: one DB round-trip ──
            $counts = (clone $query)
                ->selectRaw('status, COUNT(*) as count')
                ->groupBy('status')
                ->pluck('count', 'status')
                ->toArray();

            // ── Total user count (admin only) ──
            $totalUsers = 0;
            if ($category === 'admin') {
                $totalUsers = User::count();
            }

            // ── Derive all stats from the single grouped result ──
            $draft               = $counts[PostRequest::STATUS_DRAFT] ?? 0;
            $pendingOfficeHead   = $counts[PostRequest::STATUS_PENDING_OFFICE_HEAD] ?? 0;
            $pendingVP           = $counts[PostRequest::STATUS_PENDING_VICE_PRESIDENT] ?? 0;
            $pendingPresident    = $counts[PostRequest::STATUS_PENDING_PRESIDENT] ?? 0;
            $pendingImcQa        = $counts[PostRequest::STATUS_PENDING_IMC_QA] ?? 0;
            $approved            = $counts[PostRequest::STATUS_APPROVED] ?? 0;
            $rejected            = $counts[PostRequest::STATUS_REJECTED] ?? 0;
            $returned            = $counts[PostRequest::STATUS_RETURNED_FOR_REVISION] ?? 0;
            $scheduled           = $counts[PostRequest::STATUS_SCHEDULED] ?? 0;
            $published           = $counts[PostRequest::STATUS_PUBLISHED] ?? 0;

            $totalSubmissions = array_sum($counts);
            
            $pendingReview = 0;
            if ($category === 'approver') {
                if ($role === 'vice_president') {
                    $pendingReview = $pendingVP;
                } elseif ($role === 'imc_qa_checker') {
                    $pendingReview = $pendingImcQa;
                } else { // office_head
                    $pendingReview = $pendingOfficeHead;
                }
            } else {
                $pendingReview = $pendingOfficeHead + $pendingVP + $pendingPresident + $pendingImcQa;
            }

            return [
                'total_users'        => $totalUsers,
                'total_submissions'  => $totalSubmissions,
                'total'              => $totalSubmissions,
                'draft'              => $draft,
                'pending_review'     => $pendingReview,
                'pending'            => $pendingReview,
                'approved_posts'     => $approved,
                'approved'           => $approved,
                'rejected'           => $rejected,
                'returned_revision'  => $returned,
                'returned_for_revision' => $returned,
                'scheduled'          => $scheduled,
                'published_posts'    => $published,
                'published'          => $published,
            ];
        });

        return response()->json([
            'success' => true,
            'data' => $stats,
        ]);
    }

    /**
     * Recent activity — cached 60 seconds.
     */
    public function getRecentActivity(Request $request): JsonResponse
    {
        $user = $request->user();
        $category = $user->roleCategory();
        $role = $user->workflowRole();

        $cacheKey = 'dashboard_recent_activity_' . $category . '_' . $user->id;

        $activities = Cache::remember($cacheKey, 60, function () use ($user, $category, $role) {
            $query = PostRequest::with([
                'department',
                'requestor',
                'approvalWorkflows.approver',
            ]);

            // Scope activity to the user's role so it doesn't leak across roles
            if ($category === 'requestor') {
                $query->where('requestor_id', $user->id);
            } elseif ($category === 'approver') {
                if ($role !== 'imc_qa_checker') {
                    $query->where(function ($q) {
                        $q->whereNull('routing_type')
                          ->orWhere('routing_type', '!=', PostRequest::ROUTING_DIRECT_IMC);
                    });
                }
                if ($role === 'vice_president') {
                    $query->whereNotIn('status', ['draft']);
                } elseif ($role === 'imc_qa_checker') {
                    $query->whereIn('status', [
                        PostRequest::STATUS_PENDING_IMC_QA,
                        PostRequest::STATUS_APPROVED,
                        PostRequest::STATUS_SCHEDULED,
                        PostRequest::STATUS_PUBLISHING,
                        PostRequest::STATUS_PUBLISHED,
                        PostRequest::STATUS_PARTIALLY_PUBLISHED,
                PostRequest::STATUS_PUBLISH_FAILED,
                        PostRequest::STATUS_REJECTED,
                        PostRequest::STATUS_RETURNED_FOR_REVISION,
                    ]);
                } else { // office_head
                    $userPhId = $user->getEffectiveProgramHeadId();
                    $query->whereNotIn('status', ['draft'])
                          ->where(function ($q) use ($user, $userPhId) {
                              if ($userPhId) {
                                  $q->where('program_head_id', $userPhId)
                                    ->orWhereHas('requestor', fn($rq) => $rq->where('program_head_id', $userPhId))
                                    ->orWhereHas('approvalWorkflows', fn($w) => $w->where('approver_id', $user->id));
                              } else {
                                  $q->whereHas('requestor', fn($rq) => $rq->where('department', $user->department))
                                    ->orWhereHas('approvalWorkflows', fn($w) => $w->where('approver_id', $user->id));
                              }
                          });
                }
            }

            $recentPosts = $query
                ->orderBy('updated_at', 'desc')
                ->take(15)
                ->get()
                ->map(function ($post) {
                    $currentStage = $post->currentApprovalStage();
                    $requestorName = $post->requestor
                        ? trim(($post->requestor->first_name ?? '') . ' ' . ($post->requestor->last_name ?? ''))
                        : 'Unknown User';
                    $initials = $post->requestor
                        ? strtoupper(
                            substr($post->requestor->first_name ?? 'U', 0, 1) .
                            substr($post->requestor->last_name ?? 'N', 0, 1)
                        )
                        : 'UN';

                    $action = match ($post->status) {
                        PostRequest::STATUS_PUBLISHED => 'published a post',
                        PostRequest::STATUS_APPROVED => 'approved a submission for',
                        PostRequest::STATUS_PENDING_OFFICE_HEAD => 'submitted for department head review',
                        PostRequest::STATUS_PENDING_VICE_PRESIDENT => 'forwarded to vice president for',
                        PostRequest::STATUS_PENDING_PRESIDENT => 'forwarded to president for',
                        PostRequest::STATUS_PENDING_IMC_QA => 'submitted for Integrated Marketing Communications review for',
                        PostRequest::STATUS_REJECTED => 'rejected a submission for',
                        PostRequest::STATUS_RETURNED_FOR_REVISION => 'requested revision for',
                        PostRequest::STATUS_SCHEDULED => 'scheduled a post for',
                        PostRequest::STATUS_PUBLISHING => 'started publishing',
                        PostRequest::STATUS_DRAFT => 'created a draft for',
                        default => 'updated',
                    };

                    return [
                        'id' => $post->id,
                        'userInitials' => $initials,
                        'userName' => $requestorName,
                        'action' => $action,
                        'target' => $post->title,
                        'time' => $post->updated_at?->diffForHumans() ?? 'recently',
                        'platform' => $currentStage
                            ? 'Stage: ' . ($currentStage->stage_label ?? $currentStage->stage)
                            : 'Status: ' . ($post->status_label ?? $post->status),
                    ];
                });

            return $recentPosts;
        });

        return response()->json($activities);
    }

    /**
     * Analytics overview — cached for 120 seconds (heavier computation).
     * Aggregates in the DB instead of loading all rows into PHP memory.
     */
    /**
     * Analytics overview — live real-time aggregate computation.
     */
    public function getAnalyticsOverview(Request $request): JsonResponse
    {
        $period = $request->input('period', 'all_time');
        $startDate = $request->input('start_date');
        $endDate = $request->input('end_date');

        $cacheKey = 'dashboard_analytics_' . $period . '_' . ($startDate ?? '') . '_' . ($endDate ?? '');

        if ($request->boolean('fresh')) {
            Cache::forget($cacheKey);
        }

        // Cache for 5 seconds max so navigation is fast but data stays current
        $data = Cache::remember($cacheKey, 5, function () use ($period, $startDate, $endDate) {
            $baseQuery = PostRequest::query();

            if ($period === 'this_month') {
                $baseQuery->whereBetween('created_at', [now()->startOfMonth(), now()->endOfMonth()]);
            } elseif ($period === 'last_month') {
                $baseQuery->whereBetween('created_at', [now()->subMonth()->startOfMonth(), now()->subMonth()->endOfMonth()]);
            } elseif ($period === '3_months') {
                $baseQuery->where('created_at', '>=', now()->subMonths(3)->startOfDay());
            } elseif ($period === 'this_year') {
                $baseQuery->whereYear('created_at', now()->year);
            } elseif ($period === 'custom' && ($startDate || $endDate)) {
                if ($startDate && $endDate) {
                    $baseQuery->whereBetween('created_at', [
                        \Carbon\Carbon::parse($startDate)->startOfDay(),
                        \Carbon\Carbon::parse($endDate)->endOfDay()
                    ]);
                } elseif ($startDate) {
                    $baseQuery->where('created_at', '>=', \Carbon\Carbon::parse($startDate)->startOfDay());
                } elseif ($endDate) {
                    $baseQuery->where('created_at', '<=', \Carbon\Carbon::parse($endDate)->endOfDay());
                }
            }

            $prevQuery = PostRequest::query();
            if ($period === 'this_month') {
                $prevQuery->whereBetween('created_at', [now()->subMonth()->startOfMonth(), now()->subMonth()->endOfMonth()]);
            } elseif ($period === 'last_month') {
                $prevQuery->whereBetween('created_at', [now()->subMonths(2)->startOfMonth(), now()->subMonths(2)->endOfMonth()]);
            } elseif ($period === '3_months') {
                $prevQuery->whereBetween('created_at', [now()->subMonths(6)->startOfDay(), now()->subMonths(3)->startOfDay()]);
            } elseif ($period === 'this_year') {
                $prevQuery->whereYear('created_at', now()->subYear()->year);
            } elseif ($period === 'custom' && ($startDate || $endDate)) {
                if ($startDate && $endDate) {
                    $s = \Carbon\Carbon::parse($startDate);
                    $e = \Carbon\Carbon::parse($endDate);
                    $days = $s->diffInDays($e) + 1;
                    $prevQuery->whereBetween('created_at', [$s->copy()->subDays($days)->startOfDay(), $s->copy()->subSecond()]);
                } elseif ($startDate) {
                    $prevQuery->where('created_at', '<', \Carbon\Carbon::parse($startDate)->startOfDay());
                } elseif ($endDate) {
                    $prevQuery->where('created_at', '<', \Carbon\Carbon::parse($endDate)->startOfDay());
                }
            } else {
                $prevQuery->whereBetween('created_at', [now()->subMonth()->startOfMonth(), now()->subMonth()->endOfMonth()]);
            }

            // Trend change calculation helper
            $calcTrend = function ($current, $previous) {
                if ($previous == 0) {
                    if ($current == 0) {
                        return ['change' => '0%', 'direction' => 'neutral', 'arrow' => ''];
                    }
                    return ['change' => '100%', 'direction' => 'increase', 'arrow' => '↑'];
                }
                $diff = $current - $previous;
                $pct = round(($diff / $previous) * 100);
                if ($pct > 0) {
                    return ['change' => abs($pct) . '%', 'direction' => 'increase', 'arrow' => '↑'];
                } elseif ($pct < 0) {
                    return ['change' => abs($pct) . '%', 'direction' => 'decrease', 'arrow' => '↓'];
                }
                return ['change' => '0%', 'direction' => 'neutral', 'arrow' => ''];
            };

            // ── Total Volume: single count ──
            $totalVolume = (clone $baseQuery)->count();
            $prevTotalVolume = (clone $prevQuery)->count();
            $submissionsTrend = $calcTrend($totalVolume, $prevTotalVolume);

            // ── Active Users: count distinct users with at least one post ──
            $activeUsers = (clone $baseQuery)->whereNotNull('requestor_id')->distinct('requestor_id')->count('requestor_id');
            $prevActiveUsers = (clone $prevQuery)->whereNotNull('requestor_id')->distinct('requestor_id')->count('requestor_id');
            $activeUsersTrend = $calcTrend($activeUsers, $prevActiveUsers);

            // ── Compliance Rate ──
            $approvedCount = (clone $baseQuery)->whereIn('status', [
                PostRequest::STATUS_APPROVED,
                PostRequest::STATUS_PUBLISHED,
            ])->count();
            $rejectedCount = (clone $baseQuery)->whereIn('status', [
                PostRequest::STATUS_REJECTED,
                PostRequest::STATUS_RETURNED_FOR_REVISION,
                PostRequest::STATUS_PARTIALLY_PUBLISHED,
                PostRequest::STATUS_PUBLISH_FAILED,
            ])->count();
            $compliancePct = $totalVolume > 0 ? round(($approvedCount / $totalVolume) * 100) : 0;
            $prevApprovedCount = (clone $prevQuery)->whereIn('status', [
                PostRequest::STATUS_APPROVED,
                PostRequest::STATUS_PUBLISHED,
            ])->count();
            $prevCompliancePct = $prevTotalVolume > 0 ? round(($prevApprovedCount / $prevTotalVolume) * 100) : 0;
            $complianceTrend = $calcTrend($compliancePct, $prevCompliancePct);
            $complianceRateStr = $compliancePct . '%';

            // ── Pending Reviews ──
            $pendingStatuses = [
                PostRequest::STATUS_PENDING_OFFICE_HEAD,
                PostRequest::STATUS_PENDING_VICE_PRESIDENT,
                PostRequest::STATUS_PENDING_PRESIDENT,
                PostRequest::STATUS_PENDING_IMC_QA,
                PostRequest::STATUS_PUBLISHING,
                PostRequest::STATUS_SCHEDULED,
            ];
            $pendingCount = (clone $baseQuery)->whereIn('status', $pendingStatuses)->count();
            $prevPendingCount = (clone $prevQuery)->whereIn('status', $pendingStatuses)->count();
            $pendingTrend = $calcTrend($pendingCount, $prevPendingCount);

            // ── Submissions Status Breakdown ──
            $publishedCount = (clone $baseQuery)->whereIn('status', [PostRequest::STATUS_PUBLISHED])->count();
            $draftCount = (clone $baseQuery)->where('status', PostRequest::STATUS_DRAFT)->count();
            $statusBreakdown = [
                [
                    'key'        => 'pending',
                    'label'      => 'Pending Reviews',
                    'count'      => $pendingCount,
                    'percentage' => $totalVolume > 0 ? round(($pendingCount / $totalVolume) * 100) : 0,
                    'color'      => '#F97316',
                ],
                [
                    'key'        => 'rejected',
                    'label'      => 'Rejected',
                    'count'      => $rejectedCount,
                    'percentage' => $totalVolume > 0 ? round(($rejectedCount / $totalVolume) * 100) : 0,
                    'color'      => '#10B981',
                ],
                [
                    'key'        => 'published',
                    'label'      => 'Published',
                    'count'      => $publishedCount,
                    'percentage' => $totalVolume > 0 ? round(($publishedCount / $totalVolume) * 100) : 0,
                    'color'      => '#3B82F6',
                ],
                [
                    'key'        => 'draft',
                    'label'      => 'Draft',
                    'count'      => $draftCount,
                    'percentage' => $totalVolume > 0 ? round(($draftCount / $totalVolume) * 100) : 0,
                    'color'      => '#64748B',
                ],
            ];

            $avgVelocity = '4.2 hrs';

            // ── Department Breakdown ──
            $normalizeDeptKey = static function (?string $value): string {
                $clean = strtolower(trim((string) $value));
                if ($clean === '') {
                    return '';
                }
                return preg_replace('/[\s_]+/', ' ', $clean) ?? $clean;
            };

            $departments = \App\Models\Department::all();
            $postsWithUser = (clone $baseQuery)
                ->with(['requestor:id,department', 'department:id,department'])
                ->get(['id', 'requestor_id', 'department_id']);

            $deptCounts = [];
            $deptOriginalLabels = [];
            foreach ($postsWithUser as $pr) {
                $uDept = trim((string) ($pr->requestor?->department ?: $pr->department?->department ?: ''));
                if ($uDept !== '') {
                    $norm = $normalizeDeptKey($uDept);
                    $deptCounts[$norm] = ($deptCounts[$norm] ?? 0) + 1;
                    if (!isset($deptOriginalLabels[$norm])) {
                        $deptOriginalLabels[$norm] = $uDept;
                    }
                }
            }

            $matchedKeys = [];
            $departmentBreakdown = $departments->map(function ($dept) use ($deptCounts, $totalVolume, $normalizeDeptKey, &$matchedKeys) {
                $deptName = $dept->display_name ?? $dept->name;
                $normName = $normalizeDeptKey($dept->name);
                $normDisp = $normalizeDeptKey($dept->display_name);

                $count = 0;
                if ($normName !== '' && isset($deptCounts[$normName])) {
                    $count += $deptCounts[$normName];
                    $matchedKeys[$normName] = true;
                }
                if ($normDisp !== '' && $normDisp !== $normName && isset($deptCounts[$normDisp])) {
                    $count += $deptCounts[$normDisp];
                    $matchedKeys[$normDisp] = true;
                }

                return [
                    'name'       => $deptName,
                    'count'      => (int) $count,
                    'percentage' => $totalVolume > 0 ? round(((int) $count / $totalVolume) * 100) : 0,
                    'barColor'   => '#7C3AED',
                ];
            });

            // Preserve any submissions whose requestor department name does not match a row in departments table
            foreach ($deptCounts as $normKey => $count) {
                if (!isset($matchedKeys[$normKey])) {
                    $departmentBreakdown->push([
                        'name'       => $deptOriginalLabels[$normKey] ?? ucwords($normKey),
                        'count'      => (int) $count,
                        'percentage' => $totalVolume > 0 ? round(((int) $count / $totalVolume) * 100) : 0,
                        'barColor'   => '#7C3AED',
                    ]);
                }
            }

            $departmentBreakdown = $departmentBreakdown->sortByDesc('count')->values();

            // ── Platform Stats ──
            $driver = \Illuminate\Support\Facades\DB::getDriverName();
            if ($driver === 'pgsql') {
                $platformRaw = (clone $baseQuery)->selectRaw("
                        COUNT(CASE WHEN target_platforms::text ILIKE '%facebook%' THEN 1 END) as facebook_count,
                        COUNT(CASE WHEN target_platforms::text ILIKE '%instagram%' THEN 1 END) as instagram_count,
                        COUNT(CASE WHEN target_platforms::text ILIKE '%website%' OR target_platforms::text ILIKE '%web%' OR target_platforms::text ILIKE '%wordpress%' OR target_platforms::text ILIKE '%portal%' OR target_platforms::text ILIKE '%\"wp\"%' THEN 1 END) as website_count
                    ")->first();
            } else {
                $platformRaw = (clone $baseQuery)->selectRaw("
                        COUNT(CASE WHEN LOWER(target_platforms) LIKE '%facebook%' THEN 1 END) as facebook_count,
                        COUNT(CASE WHEN LOWER(target_platforms) LIKE '%instagram%' THEN 1 END) as instagram_count,
                        COUNT(CASE WHEN LOWER(target_platforms) LIKE '%website%' OR LOWER(target_platforms) LIKE '%web%' OR LOWER(target_platforms) LIKE '%wordpress%' OR LOWER(target_platforms) LIKE '%portal%' OR LOWER(target_platforms) LIKE '%\"wp\"%' THEN 1 END) as website_count
                    ")->first();
            }

            $facebookCount  = (int) ($platformRaw->facebook_count ?? 0);
            $instagramCount = (int) ($platformRaw->instagram_count ?? 0);
            $websiteCount   = (int) ($platformRaw->website_count ?? 0);

            $fbPercent  = $totalVolume > 0 ? round(($facebookCount / $totalVolume) * 100) : 0;
            $igPercent  = $totalVolume > 0 ? round(($instagramCount / $totalVolume) * 100) : 0;
            $webPercent = $totalVolume > 0 ? round(($websiteCount / $totalVolume) * 100) : 0;

            $platformStats = [
                [
                    'name'       => 'Facebook',
                    'count'      => $facebookCount,
                    'posts'      => $facebookCount . ' posts',
                    'percentage' => $fbPercent,
                    'reach'      => '10K Reach',
                    'icon'       => 'logo-facebook',
                    'color'      => '#1877F2',
                    'ringColor'  => '#7C3AED',
                    'bgColor'    => '#EFF6FF',
                ],
                [
                    'name'       => 'Instagram',
                    'count'      => $instagramCount,
                    'posts'      => $instagramCount . ' posts',
                    'percentage' => $igPercent,
                    'reach'      => '5K Reach',
                    'icon'       => 'logo-instagram',
                    'color'      => '#E1306C',
                    'ringColor'  => '#FB7185',
                    'bgColor'    => '#FDF2F8',
                ],
                [
                    'name'       => 'Website',
                    'count'      => $websiteCount,
                    'posts'      => $websiteCount . ' posts',
                    'percentage' => $webPercent,
                    'reach'      => '2K Reach',
                    'icon'       => 'globe-outline',
                    'color'      => '#059669',
                    'ringColor'  => '#E2E8F0',
                    'bgColor'    => '#ECFDF5',
                ],
            ];

            // ── Monthly Data for Current Year (Spline Area Chart) ──
            $currentYear = (int) date('Y');
            $monthNames  = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];

            $postsByMonth = [];
            try {
                $driver = \DB::getDriverName();
                $yearQuery = PostRequest::query()->whereYear('created_at', $currentYear);
                if ($driver === 'pgsql') {
                    $rawMonth = $yearQuery->selectRaw('EXTRACT(MONTH FROM created_at) as month, COUNT(*) as count')
                        ->groupByRaw('EXTRACT(MONTH FROM created_at)')
                        ->pluck('count', 'month')
                        ->toArray();
                } elseif ($driver === 'sqlite') {
                    $rawMonth = $yearQuery->selectRaw("cast(strftime('%m', created_at) as integer) as month, COUNT(*) as count")
                        ->groupByRaw("strftime('%m', created_at)")
                        ->pluck('count', 'month')
                        ->toArray();
                } else {
                    $rawMonth = $yearQuery->selectRaw('MONTH(created_at) as month, COUNT(*) as count')
                        ->groupByRaw('MONTH(created_at)')
                        ->pluck('count', 'month')
                        ->toArray();
                }
                foreach ($rawMonth as $mKey => $mCount) {
                    $postsByMonth[(int)$mKey] = (int)$mCount;
                }
            } catch (\Throwable $e) {
                $postsThisYear = PostRequest::query()->whereYear('created_at', $currentYear)->get(['created_at']);
                foreach ($postsThisYear as $pr) {
                    if ($pr->created_at) {
                        $m = (int) $pr->created_at->format('n');
                        $postsByMonth[$m] = ($postsByMonth[$m] ?? 0) + 1;
                    }
                }
            }

            $monthsData = [];
            $maxMonthCount = 0;
            $peakMonthObj = ['month' => 'Jan', 'count' => 0, 'index' => 0];
            $totalYearSubmissions = 0;

            foreach ($monthNames as $index => $month) {
                $monthNum = $index + 1;
                $count = (int) ($postsByMonth[$monthNum] ?? 0);
                $totalYearSubmissions += $count;
                if ($count > $maxMonthCount) {
                    $maxMonthCount = $count;
                    $peakMonthObj = [
                        'month' => $month,
                        'count' => $count,
                        'index' => $index,
                    ];
                }
                $monthsData[] = [
                    'month'       => $month,
                    'posts'       => $count,
                    'submissions' => $count,
                    'target'      => 10,
                ];
            }

            // If all months 0, default peak to current month
            if ($maxMonthCount === 0) {
                $curM = (int) date('n') - 1;
                $peakMonthObj = [
                    'month' => $monthNames[$curM] ?? 'Jan',
                    'count' => 0,
                    'index' => $curM,
                ];
            }

            // ── Platform Reach Percentages ──
            $totalPlatforms = $facebookCount + $instagramCount + $websiteCount;
            $platformReach = [
                'facebook'  => $fbPercent,
                'instagram' => $igPercent,
                'other'     => $webPercent,
            ];

            return [
                'totalVolume'          => (string) $totalVolume,
                'totalVolumeNumber'    => $totalVolume,
                'submissionsTrend'     => $submissionsTrend,
                'avgVelocity'          => $avgVelocity,
                'complianceRate'       => $complianceRateStr,
                'compliancePct'        => $compliancePct,
                'complianceTrend'      => $complianceTrend,
                'activeUsers'          => (string) $activeUsers,
                'activeUsersTrend'     => $activeUsersTrend,
                'pendingApproval'      => (string) $pendingCount,
                'pendingTrend'         => $pendingTrend,
                'contentPublished'     => (string) $publishedCount,
                'rejectedCount'        => $rejectedCount,
                'draftCount'           => $draftCount,
                'statusBreakdown'      => $statusBreakdown,
                'departmentBreakdown'  => $departmentBreakdown,
                'platformStats'        => $platformStats,
                'monthsData'           => $monthsData,
                'peakMonth'            => $peakMonthObj,
                'totalYearSubmissions' => $totalYearSubmissions,
                'platformReach'        => $platformReach,
            ];
        });

        return response()->json([
            'success' => true,
            'data' => $data,
        ]);
    }

    /**
     * Get recent policy violation trends and summary.
     */
    public function getViolationTrends(Request $request): JsonResponse
    {
        $violations = \App\Models\PolicyViolation::latest()
            ->take(50)
            ->get();

        return response()->json([
            'success' => true,
            'data' => $violations,
        ]);
    }
}


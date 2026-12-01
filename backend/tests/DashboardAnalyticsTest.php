<?php

use App\Http\Controllers\Api\DashboardController;
use App\Models\Department;
use App\Models\PostRequest;
use App\Models\User;
use Illuminate\Contracts\Console\Kernel;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\Schema;
use PHPUnit\Framework\TestCase;

final class DashboardAnalyticsTest extends TestCase
{
    protected function setUp(): void
    {
        parent::setUp();
        $app = require __DIR__ . '/../bootstrap/app.php';
        $app->make(Kernel::class)->bootstrap();
        restore_error_handler();
        restore_exception_handler();

        config([
            'database.default' => 'sqlite',
            'database.connections.sqlite.database' => ':memory:',
            'cache.default' => 'array',
        ]);
        app('db')->purge('sqlite');
        Cache::flush();

        Schema::create('departments', function (Blueprint $table) {
            $table->id();
            $table->string('name');
            $table->string('display_name')->nullable();
            $table->string('logo_path')->nullable();
            $table->boolean('is_active')->default(true);
            $table->boolean('is_system')->default(false);
            $table->text('role_categories')->nullable();
            $table->timestamps();
            $table->softDeletes();
        });

        Schema::create('users', function (Blueprint $table) {
            $table->id();
            $table->string('first_name')->nullable();
            $table->string('last_name')->nullable();
            $table->string('email')->nullable();
            $table->string('department')->nullable();
            $table->string('status')->default('active');
            $table->timestamps();
        });

        Schema::create('post_requests', function (Blueprint $table) {
            $table->id();
            $table->string('title');
            $table->text('caption_narrative')->nullable();
            $table->unsignedBigInteger('department_id')->nullable();
            $table->unsignedBigInteger('requestor_id')->nullable();
            $table->string('status');
            $table->text('target_platforms')->nullable();
            $table->timestamp('published_at')->nullable();
            $table->timestamps();
        });
    }

    public function test_default_period_is_all_time_and_aggregates_departments_and_platforms(): void
    {
        Department::create([
            'name' => 'college_of_teacher_education',
            'display_name' => 'College Of Teacher Education',
            'is_active' => true,
        ]);
        Department::create([
            'name' => 'college_of_agriculture',
            'display_name' => 'College of Agriculture',
            'is_active' => true,
        ]);

        $cteUserId = DB::table('users')->insertGetId([
            'first_name' => 'Daphnie',
            'last_name' => 'Villaver',
            'email' => 'daphnie@example.edu',
            'department' => 'College of  Teacher Education', // extra space + different case
            'created_at' => now(),
            'updated_at' => now(),
        ]);

        $customDeptUserId = DB::table('users')->insertGetId([
            'first_name' => 'Alex',
            'last_name' => 'Cruz',
            'email' => 'alex@example.edu',
            'department' => 'Office of Student Affairs', // not in departments table
            'created_at' => now(),
            'updated_at' => now(),
        ]);

        // Last month post targeting wordpress + facebook
        DB::table('post_requests')->insert([
            'title' => 'CTE LET Passing Rate',
            'requestor_id' => $cteUserId,
            'status' => PostRequest::STATUS_PUBLISHED,
            'target_platforms' => json_encode(['wordpress', 'facebook']),
            'created_at' => now()->subMonth(),
            'updated_at' => now()->subMonth(),
        ]);

        // Last month post targeting portal + instagram
        DB::table('post_requests')->insert([
            'title' => 'Student Affairs Notice',
            'requestor_id' => $customDeptUserId,
            'status' => PostRequest::STATUS_PENDING_IMC_QA,
            'target_platforms' => json_encode(['portal', 'instagram']),
            'created_at' => now()->subMonth(),
            'updated_at' => now()->subMonth(),
        ]);

        $controller = new DashboardController();
        $response = $controller->getAnalyticsOverview(Request::create('/api/dashboard/analytics', 'GET', ['fresh' => 1]));
        $payload = $response->getData(true)['data'];

        // Default period is all_time so last-month posts appear even on the 1st of a new month
        $this->assertSame(2, $payload['totalVolumeNumber']);
        $this->assertSame('1', $payload['contentPublished']);
        $this->assertSame('1', $payload['pendingApproval']);

        // Department breakdown matches normalized spacing/casing and preserves unmatched departments
        $deptByName = collect($payload['departmentBreakdown'])->keyBy('name');
        $this->assertSame(1, $deptByName['College Of Teacher Education']['count']);
        $this->assertSame(50, (int) $deptByName['College Of Teacher Education']['percentage']);
        $this->assertSame(1, $deptByName['Office of Student Affairs']['count']);
        $this->assertSame(0, $deptByName['College of Agriculture']['count']);

        // Platform targets recognize facebook, instagram, and wordpress/portal as Website
        $platByName = collect($payload['platformStats'])->keyBy('name');
        $this->assertSame(1, $platByName['Facebook']['count']);
        $this->assertSame(1, $platByName['Instagram']['count']);
        $this->assertSame(2, $platByName['Website']['count']);
        $this->assertSame(100, (int) $platByName['Website']['percentage']);
    }

    public function test_this_month_period_returns_zero_when_only_last_month_has_posts(): void
    {
        $userId = DB::table('users')->insertGetId([
            'first_name' => 'Test',
            'last_name' => 'User',
            'email' => 'test@example.edu',
            'department' => 'College of Agriculture',
            'created_at' => now(),
            'updated_at' => now(),
        ]);

        DB::table('post_requests')->insert([
            'title' => 'Previous Month Post',
            'requestor_id' => $userId,
            'status' => PostRequest::STATUS_PUBLISHED,
            'target_platforms' => json_encode(['website', 'facebook']),
            'created_at' => now()->subMonth(),
            'updated_at' => now()->subMonth(),
        ]);

        $controller = new DashboardController();
        $response = $controller->getAnalyticsOverview(Request::create('/api/dashboard/analytics', 'GET', [
            'period' => 'this_month',
            'fresh' => 1,
        ]));
        $payload = $response->getData(true)['data'];

        $this->assertSame(0, $payload['totalVolumeNumber']);
        $platByName = collect($payload['platformStats'])->keyBy('name');
        $this->assertSame(0, $platByName['Facebook']['count']);
        $this->assertSame(0, $platByName['Website']['count']);
    }
}

<?php

use App\Services\AIClient;
use App\Services\AIComplianceService;
use Illuminate\Contracts\Console\Kernel;
use Illuminate\Support\Facades\Cache;
use PHPUnit\Framework\TestCase;

final class AIComplianceScoringTest extends TestCase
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
        Cache::flush();
    }

    public function test_overall_score_is_deterministically_computed_from_four_criteria_with_reasons_and_basis(): void
    {
        // Deliberately return a mismatched overall_compliance_score (99) from AI to prove PHP recalculates it to 83%
        // Exact math: (90*0.25 + 76*0.25 + 96*0.25 + 70*0.25) = 22.5 + 19 + 24 + 17.5 = 83%
        $fakeJson = json_encode([
            'overall_compliance_score' => 99,
            'overall_status' => 'compliant',
            'policy_alignment' => 'aligned',
            'analysis_logic' => 'Strong announcement overall, though event venue details should be added.',
            'suggested_improved_caption' => 'Improved caption for JMCFI event.',
            'rejection_reason_suggestion' => null,
            'revision_guidance' => 'Add venue details.',
            'checks' => [
                'accuracy' => [
                    'passed' => true,
                    'score' => 90,
                    'reason' => 'Dates and program title are clear and verifiable.',
                    'issues' => [],
                    'suggestions' => [],
                ],
                'completeness' => [
                    'passed' => true,
                    'score' => 76,
                    'reason' => '', // Test fallback synthesis
                    'issues' => ['Missing exact venue room number.'],
                    'suggestions' => ['Include the campus venue and time.'],
                ],
                'privacy' => [
                    'passed' => true,
                    'score' => 96,
                    'reason' => 'No personal student data or private contact details exposed.',
                    'issues' => [],
                    'suggestions' => [],
                ],
                'compliance' => [
                    'passed' => true,
                    'score' => 70,
                    'reason' => 'Follows posting rules but needs a clear call-to-action for social platforms.',
                    'issues' => ['No official hashtag or link included.'],
                    'suggestions' => ['Add #JMCFI and official link.'],
                ],
            ],
        ]);

        $mockClient = $this->createMock(AIClient::class);
        $mockClient->method('complete')->willReturn([
            'content' => $fakeJson,
            'tokens_used' => 250,
            'model' => 'test-model',
        ]);

        $service = new AIComplianceService($mockClient);
        $result = $service->checkDraftCompliance('Campus Announcement', 'Official JMCFI announcement caption.');

        $this->assertSame(83, $result['compliance_score']);
        $this->assertSame('needs_review', $result['overall_status']);
        $this->assertSame('partially_aligned', $result['policy_alignment']);
        $this->assertArrayNotHasKey('branding', $result['checks']);

        // Per-criterion weights, weighted points, and reason (including synthesized fallback)
        $this->assertSame(25, $result['checks']['accuracy']['weight']);
        $this->assertSame(22.5, (float) $result['checks']['accuracy']['weighted_points']);
        $this->assertSame('Dates and program title are clear and verifiable.', $result['checks']['accuracy']['reason']);
        $this->assertStringContainsString('Missing exact venue room number.', $result['checks']['completeness']['reason']);

        // Scoring basis transparency
        $this->assertNotNull($result['scoring_basis']);
        $this->assertSame(83, $result['scoring_basis']['rounded_score']);
        $this->assertSame(83.0, (float) $result['scoring_basis']['exact_total']);
        $this->assertStringContainsString('83%', $result['scoring_basis']['calculation']);
        $this->assertStringContainsString('70%–84%', $result['scoring_basis']['status_reason']);
    }

    public function test_critical_privacy_failure_forces_non_compliant_status(): void
    {
        $fakeJson = json_encode([
            'overall_compliance_score' => 88,
            'overall_status' => 'compliant',
            'policy_alignment' => 'aligned',
            'analysis_logic' => 'Contains student ID numbers.',
            'suggested_improved_caption' => 'Redacted caption.',
            'checks' => [
                'accuracy' => ['passed' => true, 'score' => 96, 'reason' => 'Accurate.', 'issues' => [], 'suggestions' => []],
                'completeness' => ['passed' => true, 'score' => 92, 'reason' => 'Complete.', 'issues' => [], 'suggestions' => []],
                'privacy' => ['passed' => false, 'score' => 40, 'reason' => 'Exposes student PII.', 'issues' => ['Student mobile numbers listed.'], 'suggestions' => ['Remove personal phone numbers.']],
                'compliance' => ['passed' => true, 'score' => 84, 'reason' => 'Format ok.', 'issues' => [], 'suggestions' => []],
            ],
        ]);

        $mockClient = $this->createMock(AIClient::class);
        $mockClient->method('complete')->willReturn([
            'content' => $fakeJson,
            'tokens_used' => 200,
            'model' => 'test-model',
        ]);

        $service = new AIComplianceService($mockClient);
        $result = $service->checkDraftCompliance('Student List', 'Student phone numbers 09171234567.');

        // Average is (96+92+40+84)/4 = 78%, and privacy < 50% forces non_compliant
        $this->assertSame(78, $result['compliance_score']);
        $this->assertSame('non_compliant', $result['overall_status']);
        $this->assertSame('not_aligned', $result['policy_alignment']);
        $this->assertFalse($result['checks']['privacy']['passed']);
    }
}

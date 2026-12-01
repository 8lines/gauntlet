<?php

declare(strict_types=1);

namespace EightLines\Gauntlet\Core\Tests\Unit\Protocol;

use EightLines\Gauntlet\Core\Protocol\EnvironmentDescriptor;
use EightLines\Gauntlet\Core\Protocol\EnvironmentKind;
use EightLines\Gauntlet\Core\Protocol\ProductionSignal;
use PHPUnit\Framework\TestCase;

final class ProductionGuardVectorsTest extends TestCase
{
    public function testItUsesTheSharedProductionPattern(): void
    {
        self::assertSame(self::fixture()['productionPattern'], ProductionSignal::PRODUCTION_PATTERN);
    }

    public function testItRefusesEverySharedProductionEnvironmentName(): void
    {
        $names = self::fixture()['environmentNames'];
        self::assertNotEmpty($names['rejected']);

        foreach ($names['rejected'] as $name) {
            self::assertTrue(ProductionSignal::matchesProductionPattern($name), $name);
            try {
                new EnvironmentDescriptor($name, EnvironmentKind::Staging);
                self::fail($name . ' must be refused.');
            } catch (\InvalidArgumentException $exception) {
                self::assertSame('Invalid non-production environment descriptor', $exception->getMessage(), $name);
            }
        }
    }

    public function testItAcceptsEverySharedNonProductionEnvironmentName(): void
    {
        $names = self::fixture()['environmentNames'];
        self::assertNotEmpty($names['accepted']);

        foreach ($names['accepted'] as $name) {
            self::assertFalse(ProductionSignal::matchesProductionPattern($name), $name);
            self::assertSame($name, (new EnvironmentDescriptor($name, EnvironmentKind::Staging))->name);
        }
    }

    public function testItReadsEveryVariableTheSharedRulesName(): void
    {
        $expected = [];
        foreach (self::fixture()['productionSignals']['rules'] as $rule) {
            $expected[] = $rule['variable'];
            if (isset($rule['when'])) {
                $expected[] = $rule['when']['variable'];
            }
        }
        $expected = array_values(array_unique($expected));
        sort($expected);
        $actual = ProductionSignal::VARIABLES;
        sort($actual);

        self::assertSame($expected, $actual);
    }

    public function testItFindsTheSharedRuntimeProductionSignals(): void
    {
        $cases = self::fixture()['productionSignals']['cases'];
        self::assertNotEmpty($cases);

        foreach ($cases as $case) {
            $env = $case['env'];
            $signal = ProductionSignal::find($env);
            if ($case['production']) {
                self::assertSame(
                    ['variable' => $case['variable'], 'value' => $env[$case['variable']]],
                    $signal,
                    $case['id'],
                );
            } else {
                self::assertNull($signal, $case['id']);
            }
        }
    }

    public function testItComparesEqualsRulesCaseSensitivelyAndIgnoresNonStringValues(): void
    {
        self::assertNull(ProductionSignal::find(['VERCEL_ENV' => 'Production']));
        self::assertNull(ProductionSignal::find(['NETLIFY' => 'TRUE', 'CONTEXT' => 'production']));
        self::assertNull(ProductionSignal::find(['ENVIRONMENT' => ['prod'], 'DEPLOY_ENV' => 1]));
        self::assertSame(
            ['variable' => 'RAILWAY_ENVIRONMENT_NAME', 'value' => 'LIVE01'],
            ProductionSignal::find(['ENVIRONMENT' => 'qa', 'RAILWAY_ENVIRONMENT_NAME' => 'LIVE01']),
        );
    }

    /** @return array<string, mixed> */
    private static function fixture(): array
    {
        $path = dirname(__DIR__, 6) . '/packages/protocol/fixtures/v1/production-guard-vectors.json';
        $bytes = file_get_contents($path);
        self::assertIsString($bytes);

        return json_decode($bytes, true, 512, JSON_THROW_ON_ERROR);
    }
}

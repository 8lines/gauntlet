<?php

declare(strict_types=1);

namespace EightLines\Gauntlet\SymfonyBundle\Tests\Unit\Support;

use EightLines\Gauntlet\SymfonyBundle\Support\AdapterConfiguration;
use EightLines\Gauntlet\SymfonyBundle\Support\AdapterEnabledGate;
use EightLines\Gauntlet\SymfonyBundle\Tests\Fixture\App\CapturingLogger;
use PHPUnit\Framework\TestCase;

final class AdapterEnabledGateTest extends TestCase
{
    private const NAME = 'VERCEL_ENV';

    private mixed $server;

    private mixed $env;

    private string|false $getenv;

    protected function setUp(): void
    {
        $this->server = $_SERVER[self::NAME] ?? null;
        $this->env = $_ENV[self::NAME] ?? null;
        $this->getenv = getenv(self::NAME);
        unset($_SERVER[self::NAME], $_ENV[self::NAME]);
        putenv(self::NAME);
    }

    protected function tearDown(): void
    {
        unset($_SERVER[self::NAME], $_ENV[self::NAME]);
        if ($this->server !== null) {
            $_SERVER[self::NAME] = $this->server;
        }
        if ($this->env !== null) {
            $_ENV[self::NAME] = $this->env;
        }
        putenv($this->getenv === false ? self::NAME : self::NAME . '=' . $this->getenv);
    }

    public function testAnEnabledAdapterWithoutSignalsIsEnabled(): void
    {
        self::assertTrue((new AdapterEnabledGate(self::configuration(true)))->isEnabled());
    }

    public function testADisabledAdapterStaysDisabledWithoutReportingSignals(): void
    {
        $_SERVER[self::NAME] = 'production';
        $logger = new CapturingLogger();

        self::assertFalse((new AdapterEnabledGate(self::configuration(false), $logger))->isEnabled());
        self::assertSame([], $logger->records);
    }

    public function testItResolvesVariablesInSymfonyOrder(): void
    {
        $gate = new AdapterEnabledGate(self::configuration(true));

        putenv(self::NAME . '=production');
        self::assertFalse($gate->isEnabled());

        $_SERVER[self::NAME] = 'preview';
        self::assertTrue($gate->isEnabled());

        $_SERVER[self::NAME] = 'production';
        $_ENV[self::NAME] = 'preview';
        self::assertTrue($gate->isEnabled());
    }

    public function testItIgnoresRequestHeadersCopiedIntoServer(): void
    {
        $_SERVER['HTTP_' . self::NAME] = 'production';
        try {
            self::assertTrue((new AdapterEnabledGate(self::configuration(true)))->isEnabled());
        } finally {
            unset($_SERVER['HTTP_' . self::NAME]);
        }
    }

    public function testItWorksWithoutALogger(): void
    {
        $_ENV[self::NAME] = 'production';

        self::assertFalse((new AdapterEnabledGate(self::configuration(true)))->isEnabled());
    }

    private static function configuration(bool $enabled): AdapterConfiguration
    {
        return new AdapterConfiguration(
            enabled: $enabled,
            applicationId: $enabled ? 'fixture-app' : null,
            applicationLabel: $enabled ? 'Fixture App' : null,
            environmentName: $enabled ? 'fixture-unit' : null,
            environmentKind: $enabled ? 'test' : null,
            profiles: [],
            idempotencySecret: $enabled ? str_repeat('s', 32) : '',
        );
    }
}

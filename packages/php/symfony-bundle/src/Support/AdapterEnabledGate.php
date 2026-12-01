<?php

declare(strict_types=1);

namespace EightLines\Gauntlet\SymfonyBundle\Support;

use EightLines\Gauntlet\Core\Protocol\ProductionSignal;
use Psr\Log\LoggerInterface;

/**
 * Decides whether the adapter serves requests: it must be enabled in the
 * configuration and the process environment must carry no runtime
 * production signal. The signal is checked on every call and never throws,
 * so a production deployment keeps booting with the adapter disabled.
 * Symfony's kernel.environment and APP_ENV are not signals.
 */
final class AdapterEnabledGate
{
    private bool $reported = false;

    public function __construct(
        private readonly AdapterConfiguration $configuration,
        private readonly ?LoggerInterface $logger = null,
    ) {
    }

    public function isEnabled(): bool
    {
        if (!$this->configuration->enabled) {
            return false;
        }

        $signal = ProductionSignal::find(self::processEnvironment());
        if ($signal === null) {
            return true;
        }
        if (!$this->reported) {
            $this->reported = true;
            $this->logger?->error(sprintf(
                'Gauntlet adapter stays disabled: the process environment sets %s=%s, a production signal.',
                $signal['variable'],
                (string) preg_replace('/[\x00-\x1f\x7f]/', '?', $signal['value']),
            ), $signal);
        }

        return false;
    }

    /**
     * Reads the signal variables the way Symfony resolves %env()%: $_ENV,
     * then $_SERVER, then getenv(). No signal name starts with HTTP_, so
     * request headers copied into $_SERVER never count.
     *
     * @return array<string, mixed>
     */
    private static function processEnvironment(): array
    {
        $environment = [];
        foreach (ProductionSignal::VARIABLES as $name) {
            if (isset($_ENV[$name])) {
                $environment[$name] = $_ENV[$name];
            } elseif (isset($_SERVER[$name])) {
                $environment[$name] = $_SERVER[$name];
            } else {
                $value = getenv($name);
                if ($value !== false) {
                    $environment[$name] = $value;
                }
            }
        }

        return $environment;
    }
}

<?php

declare(strict_types=1);

namespace EightLines\Gauntlet\Core\Protocol;

/**
 * The non-production guard shared by every official Gauntlet SDK.
 *
 * The rules mirror packages/protocol/fixtures/v1/production-guard-vectors.json.
 * NODE_ENV and APP_ENV are deliberately not signals: staging deployments run
 * with NODE_ENV=production or APP_ENV=prod.
 */
final class ProductionSignal
{
    public const PRODUCTION_PATTERN = '(^|[._:-])(prod|prd|production|live)[0-9]*($|[._:-])';

    /** Every environment variable the rules read, in rule order. */
    public const VARIABLES = [
        'VERCEL_ENV',
        'CONTEXT',
        'NETLIFY',
        'ENVIRONMENT',
        'DEPLOY_ENV',
        'DEPLOYMENT_ENVIRONMENT',
        'RAILWAY_ENVIRONMENT',
        'RAILWAY_ENVIRONMENT_NAME',
    ];

    /** @var list<array{variable: string, equals?: string, pattern?: true, when?: array{variable: string, equals: string}}> */
    private const RULES = [
        ['variable' => 'VERCEL_ENV', 'equals' => 'production'],
        ['variable' => 'CONTEXT', 'equals' => 'production', 'when' => ['variable' => 'NETLIFY', 'equals' => 'true']],
        ['variable' => 'ENVIRONMENT', 'pattern' => true],
        ['variable' => 'DEPLOY_ENV', 'pattern' => true],
        ['variable' => 'DEPLOYMENT_ENVIRONMENT', 'pattern' => true],
        ['variable' => 'RAILWAY_ENVIRONMENT', 'pattern' => true],
        ['variable' => 'RAILWAY_ENVIRONMENT_NAME', 'pattern' => true],
    ];

    private function __construct()
    {
    }

    public static function matchesProductionPattern(string $value): bool
    {
        return preg_match('/' . self::PRODUCTION_PATTERN . '/iD', $value) === 1;
    }

    /**
     * Returns the first rule that marks the environment as production.
     *
     * @param array<array-key, mixed> $env
     * @return array{variable: string, value: string}|null
     */
    public static function find(array $env): ?array
    {
        foreach (self::RULES as $rule) {
            $value = self::value($env, $rule['variable']);
            if ($value === null) {
                continue;
            }
            if (isset($rule['when']) && self::value($env, $rule['when']['variable']) !== $rule['when']['equals']) {
                continue;
            }
            $matches = isset($rule['equals'])
                ? $value === $rule['equals']
                : self::matchesProductionPattern($value);
            if ($matches) {
                return ['variable' => $rule['variable'], 'value' => $value];
            }
        }

        return null;
    }

    /** @param array<array-key, mixed> $env */
    private static function value(array $env, string $variable): ?string
    {
        $value = $env[$variable] ?? null;

        return is_string($value) && $value !== '' ? $value : null;
    }
}

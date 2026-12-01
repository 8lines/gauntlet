<?php

declare(strict_types=1);

namespace EightLines\Gauntlet\SymfonyBundle\Tests\Integration;

use EightLines\Gauntlet\SymfonyBundle\Tests\Fixture\App\CapturingLogger;
use Psr\Log\LogLevel;
use Symfony\Bundle\FrameworkBundle\KernelBrowser;

final class AdapterProductionSignalHttpTest extends BundleWebTestCase
{
    /** @var array<string, array{server: mixed, env: mixed, getenv: string|false}> */
    private array $saved = [];

    protected function tearDown(): void
    {
        foreach ($this->saved as $name => $saved) {
            self::restore($_SERVER, $name, $saved['server']);
            self::restore($_ENV, $name, $saved['env']);
            putenv($saved['getenv'] === false ? $name : $name . '=' . $saved['getenv']);
        }
        $this->saved = [];
        parent::tearDown();
    }

    public function testARuntimeProductionSignalKeepsAnEnabledAdapterDisabledAndLogsItOnce(): void
    {
        $client = self::createClient();
        $client->disableReboot();
        $client->request('GET', '/_gauntlet/v1/health');
        self::assertResponseIsSuccessful();

        $this->setVariable('VERCEL_ENV', 'production', 'server');
        $this->assertDisabled($client, 'GET', '/_gauntlet/v1/manifest');
        $this->assertDisabled($client, 'POST', '/_gauntlet/v1/operations/fixture.echo/runs');
        $this->assertDisabled($client, 'POST', '/_gauntlet/v1/data-sources/fixture.users/query');
        $client->request('GET', '/host-route');
        self::assertResponseStatusCodeSame(404);
        self::assertNotSame('application/problem+json', $client->getResponse()->headers->get('Content-Type'));

        $logger = self::getContainer()->get('logger');
        self::assertInstanceOf(CapturingLogger::class, $logger);
        $errors = array_values(array_filter(
            $logger->recordsAt(LogLevel::ERROR),
            static fn (array $record): bool => str_contains($record['message'], 'production signal'),
        ));
        self::assertCount(1, $errors);
        self::assertSame(['variable' => 'VERCEL_ENV', 'value' => 'production'], $errors[0]['context']);
        self::assertStringContainsString('VERCEL_ENV', $errors[0]['message']);
    }

    public function testASignalInEnvKeepsRoutesUnderAnotherPrefixDisabled(): void
    {
        $client = self::createClient(['environment' => 'prefixed']);
        $this->setVariable('DEPLOY_ENV', 'eu-prd', 'env');

        $this->assertDisabled($client, 'GET', '/internal/_gauntlet/v1/health');
        $this->assertDisabled($client, 'GET', '/internal/_gauntlet/v1/manifest');
        $this->assertDisabled($client, 'POST', '/internal/_gauntlet/v1/data-sources/fixture.users/resolve');
        $this->assertDisabled($client, 'POST', '/internal/_gauntlet/v1/uploads');
    }

    public function testASignalVisibleOnlyThroughGetenvKeepsTheAdapterDisabled(): void
    {
        $client = self::createClient();
        $this->setVariable('RAILWAY_ENVIRONMENT_NAME', 'production', 'getenv');

        $this->assertDisabled($client, 'GET', '/_gauntlet/v1/manifest');
    }

    public function testFrameworkEnvironmentNamesAreNotProductionSignals(): void
    {
        $client = self::createClient();
        $this->setVariable('APP_ENV', 'prod', 'server');
        $this->setVariable('NODE_ENV', 'production', 'env');
        $this->setVariable('VERCEL_ENV', 'preview', 'getenv');

        $client->request('GET', '/_gauntlet/v1/manifest');
        self::assertResponseIsSuccessful();
    }

    private function setVariable(string $name, string $value, string $source): void
    {
        if (!isset($this->saved[$name])) {
            $this->saved[$name] = [
                'server' => $_SERVER[$name] ?? null,
                'env' => $_ENV[$name] ?? null,
                'getenv' => getenv($name),
            ];
        }
        unset($_SERVER[$name], $_ENV[$name]);
        putenv($name);
        match ($source) {
            'server' => $_SERVER[$name] = $value,
            'env' => $_ENV[$name] = $value,
            'getenv' => putenv($name . '=' . $value),
        };
    }

    /** @param array<array-key, mixed> $target */
    private static function restore(array &$target, string $name, mixed $value): void
    {
        if ($value === null) {
            unset($target[$name]);
        } else {
            $target[$name] = $value;
        }
    }

    private function assertDisabled(KernelBrowser $client, string $method, string $path): void
    {
        $client->request($method, $path, server: ['CONTENT_TYPE' => 'application/json'], content: '{}');
        $response = $client->getResponse();
        self::assertSame(503, $response->getStatusCode(), $path);
        self::assertSame('application/problem+json', $response->headers->get('Content-Type'), $path);
        self::assertSame('urn:gauntlet:problem:adapter-disabled', $this->responseJson($response)['type'], $path);
    }
}

<?php

declare(strict_types=1);

namespace EightLines\Gauntlet\SymfonyBundle\Tests\Integration;

final class AdapterExceptionBoundaryHttpTest extends BundleWebTestCase
{
    public function testExceptionsOutsideControllerTryBlocksBecomeTheSanitizedInternalProblem(): void
    {
        foreach (['throwing_handler', 'throwing_handler_prefixed'] as $environment) {
            self::ensureKernelShutdown();
            $client = self::createClient(['environment' => $environment, 'debug' => true]);
            $prefix = $environment === 'throwing_handler' ? '' : '/internal';

            foreach ([
                ['GET', '/_gauntlet/v1/manifest'],
                ['GET', '/_gauntlet/v1/operations/fixture.echo'],
                ['POST', '/_gauntlet/v1/operations/fixture.echo/runs'],
                ['GET', '/_gauntlet/v1/runs/fixture-run'],
            ] as [$method, $path]) {
                $label = $environment . ' ' . $path;
                $client->request($method, $prefix . $path, server: ['CONTENT_TYPE' => 'application/json'], content: '{}');
                $response = $client->getResponse();
                $body = (string) $response->getContent();

                self::assertSame(500, $response->getStatusCode(), $label);
                self::assertSame('application/problem+json', $response->headers->get('Content-Type'), $label);
                $problem = $this->responseJson($response);
                self::assertSame('urn:gauntlet:problem:adapter-internal-error', $problem['type'], $label);
                self::assertSame(500, $problem['status'], $label);
                self::assertMatchesRegularExpression('/^gauntlet-[a-f0-9]{24}$/D', $problem['correlationId'], $label);
                foreach (['418273', 'RuntimeException', 'ThrowingConstructorOperation', '.php'] as $leak) {
                    self::assertStringNotContainsString($leak, $body, $label);
                }
            }
        }
    }

    public function testHostApplicationErrorsKeepTheFrameworkErrorHandling(): void
    {
        $client = self::createClient(['environment' => 'throwing_handler']);
        $client->request('GET', '/host-route');

        self::assertResponseStatusCodeSame(404);
        self::assertNotSame('application/problem+json', $client->getResponse()->headers->get('Content-Type'));
    }
}

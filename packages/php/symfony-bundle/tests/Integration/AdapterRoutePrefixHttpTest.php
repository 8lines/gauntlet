<?php

declare(strict_types=1);

namespace EightLines\Gauntlet\SymfonyBundle\Tests\Integration;

use Symfony\Bundle\FrameworkBundle\KernelBrowser;
use Symfony\Component\Routing\RouterInterface;

final class AdapterRoutePrefixHttpTest extends BundleWebTestCase
{
    public function testEveryAdapterRouteStaysDisabledWhenTheRoutesAreImportedUnderAnotherPrefix(): void
    {
        $client = self::createClient(['environment' => 'disabled_prefixed']);
        $routes = $this->adapterRoutes();
        self::assertCount(11, $routes);

        foreach ($routes as $name => [$method, $path]) {
            self::assertStringStartsWith('/internal/_gauntlet/v1/', $path, $name);
            $this->assertDisabled($client, $method, $path, $name);
        }
    }

    public function testAnAdapterControllerReachedThroughAServiceAliasStaysDisabled(): void
    {
        $client = self::createClient(['environment' => 'disabled_prefixed']);

        $this->assertDisabled($client, 'GET', '/aliased-manifest', 'aliased manifest');
    }

    public function testPrefixedRoutesServeWhileEnabled(): void
    {
        $client = self::createClient(['environment' => 'prefixed']);
        $client->request('GET', '/internal/_gauntlet/v1/health');

        self::assertResponseIsSuccessful();
        self::assertSame(['status' => 'ok', 'protocolVersion' => '1.0'], $this->responseJson($client->getResponse()));
    }

    /** @return array<string, array{string, string}> */
    private function adapterRoutes(): array
    {
        $router = self::getContainer()->get('router');
        self::assertInstanceOf(RouterInterface::class, $router);

        $routes = [];
        foreach ($router->getRouteCollection()->all() as $name => $route) {
            if (!str_starts_with($name, 'gauntlet_v1_')) {
                continue;
            }
            $methods = $route->getMethods();
            self::assertCount(1, $methods, $name);
            $routes[$name] = [$methods[0], (string) preg_replace('/\{[^}]+\}/', 'fixture-id', $route->getPath())];
        }

        return $routes;
    }

    private function assertDisabled(KernelBrowser $client, string $method, string $path, string $label): void
    {
        $client->request($method, $path, server: ['CONTENT_TYPE' => 'application/json'], content: '{}');
        $response = $client->getResponse();
        self::assertSame(503, $response->getStatusCode(), $label);
        self::assertSame('application/problem+json', $response->headers->get('Content-Type'), $label);
        self::assertSame(
            'urn:gauntlet:problem:adapter-disabled',
            $this->responseJson($response)['type'],
            $label,
        );
    }
}

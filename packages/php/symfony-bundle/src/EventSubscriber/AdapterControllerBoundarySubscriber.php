<?php

declare(strict_types=1);

namespace EightLines\Gauntlet\SymfonyBundle\EventSubscriber;

use EightLines\Gauntlet\SymfonyBundle\Controller\AdapterController;
use EightLines\Gauntlet\SymfonyBundle\Http\ProblemResponseFactory;
use EightLines\Gauntlet\SymfonyBundle\Http\RawAdapterTargetGuard;
use EightLines\Gauntlet\SymfonyBundle\Support\AdapterEnabledGate;
use Symfony\Component\EventDispatcher\EventSubscriberInterface;
use Symfony\Component\HttpFoundation\Request;
use Symfony\Component\HttpFoundation\Response;
use Symfony\Component\HttpKernel\Event\ControllerEvent;
use Symfony\Component\HttpKernel\Event\ExceptionEvent;
use Symfony\Component\HttpKernel\Event\RequestEvent;
use Symfony\Component\HttpKernel\KernelEvents;

/**
 * Applies the enabled gate and the exception boundary to the bundle's
 * controllers wherever the application mounts their routes, so a route
 * import under another prefix cannot bypass the disabled state and an
 * exception never reaches the framework error page.
 */
final readonly class AdapterControllerBoundarySubscriber implements EventSubscriberInterface
{
    /** @param \Closure(): AdapterEnabledGate $gate */
    public function __construct(
        private \Closure $gate,
        private RawAdapterTargetGuard $targetGuard,
        private ProblemResponseFactory $problems,
    ) {
    }

    public function onKernelRequest(RequestEvent $event): void
    {
        if (self::isAdapterController($event->getRequest()->attributes->get('_controller'))
            && !($this->gate)()->isEnabled()) {
            $event->setResponse($this->problems->disabled());
        }
    }

    public function onKernelController(ControllerEvent $event): void
    {
        $controller = $event->getController();
        $target = is_array($controller) ? ($controller[0] ?? null) : $controller;
        if ($target instanceof AdapterController && !($this->gate)()->isEnabled()) {
            $problems = $this->problems;
            $event->setController(static fn (): Response => $problems->disabled());
        }
    }

    public function onKernelException(ExceptionEvent $event): void
    {
        $request = $event->getRequest();
        if (!self::isAdapterController($request->attributes->get('_controller'))
            && !$this->targetsAdapter($request)) {
            return;
        }

        try {
            $enabled = ($this->gate)()->isEnabled();
        } catch (\Throwable) {
            $enabled = true;
        }
        $event->allowCustomResponseCode();
        $event->setResponse($enabled ? $this->problems->internal() : $this->problems->disabled());
    }

    public static function getSubscribedEvents(): array
    {
        return [
            // Right after the RouterListener (32) has set _controller.
            KernelEvents::REQUEST => ['onKernelRequest', 31],
            KernelEvents::CONTROLLER => ['onKernelController', 512],
            // After ErrorListener::logKernelException (0), before the error page (-128).
            KernelEvents::EXCEPTION => ['onKernelException', -32],
        ];
    }

    private static function isAdapterController(mixed $controller): bool
    {
        if (is_array($controller)) {
            $controller = $controller[0] ?? null;
        }
        if (is_object($controller)) {
            return $controller instanceof AdapterController;
        }
        if (!is_string($controller) || $controller === '') {
            return false;
        }
        $class = explode('::', $controller, 2)[0];

        return class_exists($class) && is_a($class, AdapterController::class, true);
    }

    private function targetsAdapter(Request $request): bool
    {
        return $this->targetGuard->requestTargetsAdapter($request->getRequestUri(), $request->getPathInfo());
    }
}

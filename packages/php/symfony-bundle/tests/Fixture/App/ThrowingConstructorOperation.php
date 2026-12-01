<?php

declare(strict_types=1);

namespace EightLines\Gauntlet\SymfonyBundle\Tests\Fixture\App;

use EightLines\Gauntlet\Core\Contract\OperationHandler;
use EightLines\Gauntlet\Core\Contract\RunContext;
use EightLines\Gauntlet\Core\Definition\OperationDefinition;
use EightLines\Gauntlet\Core\Result\OperationResult;
use EightLines\Gauntlet\SymfonyBundle\Attribute\AsGauntletOperation;

#[AsGauntletOperation]
final class ThrowingConstructorOperation implements OperationHandler
{
    public function __construct()
    {
        throw new \RuntimeException('private handler construction detail 418273');
    }

    public function definition(): OperationDefinition
    {
        throw new \LogicException('Unreachable definition.');
    }

    public function execute(object $input, RunContext $context): OperationResult
    {
        throw new \LogicException('Unreachable execution.');
    }
}

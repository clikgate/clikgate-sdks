<?php

declare(strict_types=1);

namespace Clikgate\Laravel\Facades;

use Illuminate\Support\Facades\Facade;

/**
 * @method static void goal(string $key, array<string, mixed> $options)
 * @method static \Clikgate\Goals goals()
 * @method static \Clikgate\Links links()
 * @method static \Clikgate\Conversions conversions()
 * @method static \Clikgate\Payments payments()
 * @method static \Clikgate\Clicks clicks()
 * @method static \Clikgate\KnownCustomers knownCustomers()
 * @method static \Clikgate\Referrals referrals()
 * @method static \Clikgate\ReferralCodes referralCodes()
 * @method static \Clikgate\CreatorProgramme creatorProgramme()
 * @method static \Clikgate\Privacy privacy()
 * @method static \Clikgate\People people()
 * @method static \Clikgate\Installs installs()
 * @method static \Clikgate\Codes codes()
 * @method static \Clikgate\Customers customers()
 * @method static \Clikgate\Segments segments()
 * @method static \Clikgate\QuestionAnswers questionAnswers()
 * @method static \Clikgate\Flows flows()
 * @method static \Clikgate\WebsiteMessages websiteMessages()
 * @method static \Clikgate\DiscountCodeLists discountCodeLists()
 * @method static \Clikgate\CustomerImports customerImports()
 * @method static \Clikgate\Installations installations()
 * @method static \Clikgate\Carts carts()
 * @method static \Clikgate\Push push()
 * @method static \Clikgate\ClickIds clickIds()
 * @method static void consentUsing(?callable $callback)
 * @method static \Clikgate\Generated\ApiClient api()
 * @method static \Clikgate\MessageSigning signing()
 * @method static \Clikgate\Messages messages()
 * @method static array<string, mixed>|null config()
 * @method static bool flush(float $timeout = 10.0)
 * @method static \Clikgate\Model\WebhookEvent verifyWebhook(string $rawBody, ?string $signatureHeader, string $secret, int $tolerance = 300)
 * @method static string createIdentityToken(string $customerId, array{appId?: ?string, issuedAt?: ?int, customerSince?: \DateTimeInterface|int|null} $options = [])
 * @method static array<string, mixed> identifyUser(array<string, mixed> $params, array<string, mixed> $requestOptions = [])
 * @method static \Clikgate\Clikgate client()
 *
 * @see \Clikgate\Laravel\ClikgateManager
 */
final class Clikgate extends Facade
{
    protected static function getFacadeAccessor(): string
    {
        return 'clikgate';
    }
}

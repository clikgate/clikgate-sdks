package clikgate

// The services hang off Client (client.Links, client.Referrals, …). Each is a small struct that points back at its
// client; its methods are in the file named after it (links.go, referrals.go, …).

// GoalsService sends goal events (client.Goals).
type GoalsService struct{ c *Client }

// ConversionsService is the older conversions API (client.Conversions).
type ConversionsService struct{ c *Client }

// PaymentsService confirms payments your server verified (client.Payments).
type PaymentsService struct{ c *Client }

// LinksService manages short links (client.Links).
type LinksService struct{ c *Client }

// ClicksService reads clicks (client.Clicks).
type ClicksService struct{ c *Client }

// ClickIDsService reads, keeps and checks click IDs (client.ClickIDs).
type ClickIDsService struct{ c *Client }

// KnownCustomersService imports and removes customers you had before Clikgate (client.KnownCustomers).
type KnownCustomersService struct{ c *Client }

// ReferralsService manages referrals (client.Referrals).
type ReferralsService struct{ c *Client }

// PrivacyService makes and reads privacy requests (client.Privacy).
type PrivacyService struct{ c *Client }

// PeopleService reads and labels people (client.People).
type PeopleService struct{ c *Client }

// InstallsService reads app installs (client.Installs).
type InstallsService struct{ c *Client }

// CodesService redeems codes (client.Codes).
type CodesService struct{ c *Client }

// CustomersService is the Customer Trail (client.Customers).
type CustomersService struct{ c *Client }

// SegmentsService manages segments (client.Segments).
type SegmentsService struct{ c *Client }

// QuestionAnswersService reads the answers to the question blocks of in-app messages (client.QuestionAnswers).
type QuestionAnswersService struct{ c *Client }

// FlowsService manages flows, the people in them and their reports (client.Flows).
type FlowsService struct{ c *Client }

// WebsiteMessagesService manages the messages the web script shows on your website (client.WebsiteMessages).
type WebsiteMessagesService struct{ c *Client }

// DiscountCodeListsService manages the discount code lists flow steps give codes from (client.DiscountCodeLists).
type DiscountCodeListsService struct{ c *Client }

// CustomerImportsService imports your existing customers and their past payments (client.CustomerImports).
type CustomerImportsService struct{ c *Client }

// InstallationsService reports push results for app installations and reads uninstall check requests
// (client.Installations).
type InstallationsService struct{ c *Client }

// CartsService sends cart events from your server (client.Carts).
type CartsService struct{ c *Client }

// PushService manages push sent by Clikgate: the sending switch and status, the app's push keys and test sends
// (client.Push).
type PushService struct{ c *Client }

// (MessagesService, client.Messages, is in messages.go.)

// ReferralCodesService manages custom referral codes (client.ReferralCodes).
type ReferralCodesService struct{ c *Client }

// CreatorProgrammeService is the creator programme from your server (client.CreatorProgramme).
type CreatorProgrammeService struct{ c *Client }

// WebhooksService verifies webhooks with the client's clock (client.Webhooks).
type WebhooksService struct{ c *Client }

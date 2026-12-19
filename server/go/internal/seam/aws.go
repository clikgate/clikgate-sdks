package seam

import (
	"context"
	"time"
)

// AWSCredentials are what AWS signs requests with.
type AWSCredentials struct {
	AccessKeyID, SecretAccessKey, SessionToken string
}

// AWSRequest is a POST to sign with AWS Signature Version 4.
type AWSRequest struct {
	URL, ContentType, Body, Region, Service string
	Credentials                             AWSCredentials
	Now                                     time.Time
}

// The AWS parts of message signing's key vaults, for the Amazon SES connector. signing/internal/vault sets them; it is
// part of every program that has the clikgate package.
var (
	// SignAWS gives the headers of a signed request.
	SignAWS func(request AWSRequest) (map[string]string, error)
	// FindAWSCredentials finds credentials where the process runs, and keeps them until shortly before they run out.
	FindAWSCredentials func(region string) func(ctx context.Context) (AWSCredentials, error)
)

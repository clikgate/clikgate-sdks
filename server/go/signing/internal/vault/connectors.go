package vault

import (
	"context"

	"github.com/clikgate/clikgate-go/internal/seam"
)

// The Amazon SES connector signs its requests and finds its credentials as the AWS key vault does.
func init() {
	seam.SignAWS = func(request seam.AWSRequest) (map[string]string, error) {
		return SignAWSRequest(AWSRequest{Method: "POST", URL: request.URL, Headers: map[string]string{"content-type": request.ContentType}, Body: request.Body,
			Region: request.Region, Service: request.Service, Credentials: AWSCredentials(request.Credentials), Now: request.Now})
	}
	seam.FindAWSCredentials = func(region string) func(ctx context.Context) (seam.AWSCredentials, error) {
		find := awsCredentials(newSeams(Options{}), region)
		return func(ctx context.Context) (seam.AWSCredentials, error) {
			found, err := find(ctx)
			return seam.AWSCredentials(found), err
		}
	}
}

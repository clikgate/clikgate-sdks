package vault

// Port of signing/src/vault/aws.ts: AWS KMS (SPEC 16). The key stays in KMS; this sends it the signing input
// (Ed25519) or its SHA-256 (P-256) and reads the signature back. Plain HTTPS calls signed with AWS Signature
// Version 4, written here by hand; no client library.

import (
	"context"
	"math"
	"net/url"
	"regexp"
	"sort"
	"strings"
	"time"

	"github.com/clikgate/clikgate-go/signing/internal/sigcore"
)

// AWSRequest is one request to sign with AWS Signature Version 4.
type AWSRequest struct {
	Method string
	URL    string
	// Headers are the headers to send besides the ones the signing adds. All of them are signed.
	Headers     map[string]string
	Body        string
	Region      string
	Service     string
	Credentials AWSCredentials
	Now         time.Time
}

// SignAWSRequest signs a request with AWS Signature Version 4. It returns the headers to send: the given ones plus
// x-amz-date, x-amz-security-token (with a session token) and authorization. The host header is signed but left
// for the HTTP client to send (Go sends it from the URL).
//
//	headers, err := SignAWSRequest(AWSRequest{Method: "POST", URL: "https://kms.eu-west-1.amazonaws.com/",
//		Headers: map[string]string{"content-type": "application/x-amz-json-1.1"}, Body: text,
//		Region: "eu-west-1", Service: "kms", Credentials: creds, Now: time.Now()})
func SignAWSRequest(request AWSRequest) (map[string]string, error) {
	address, err := url.Parse(request.URL)
	if err != nil || address.Host == "" {
		return nil, vaultError("the AWS address can't be used")
	}
	stamp := request.Now.UTC().Format("20060102T150405Z")
	day := stamp[:8]
	headers := map[string]string{}
	for name, value := range request.Headers {
		headers[name] = value
	}
	headers["x-amz-date"] = stamp
	if request.Credentials.SessionToken != "" {
		headers["x-amz-security-token"] = request.Credentials.SessionToken
	}
	signed := map[string]string{"host": urlHost(address)}
	// Header names in lowercase and values with their spaces drawn together: ASCII only, as everywhere in the core
	for name, value := range headers {
		signed[sigcore.ASCIILower(name)] = spacesTogether.ReplaceAllString(sigcore.TrimSpaces(value), " ")
	}
	names := make([]string, 0, len(signed))
	for name := range signed {
		names = append(names, name)
	}
	sort.Strings(names)
	lines := []string{request.Method, urlPath(address), canonicalQuery(address.RawQuery)}
	for _, name := range names {
		lines = append(lines, name+":"+signed[name])
	}
	lines = append(lines, "", strings.Join(names, ";"), sigcore.HexEncode(sigcore.SHA256([]byte(request.Body))))
	canonical := strings.Join(lines, "\n")
	scope := day + "/" + request.Region + "/" + request.Service + "/aws4_request"
	toSign := strings.Join([]string{"AWS4-HMAC-SHA256", stamp, scope, sigcore.HexEncode(sigcore.SHA256([]byte(canonical)))}, "\n")
	key := sigcore.HMACSHA256([]byte("AWS4"+request.Credentials.SecretAccessKey), []byte(day))
	for _, part := range []string{request.Region, request.Service, "aws4_request"} {
		key = sigcore.HMACSHA256(key, []byte(part))
	}
	signature := sigcore.HexEncode(sigcore.HMACSHA256(key, []byte(toSign)))
	headers["authorization"] = "AWS4-HMAC-SHA256 Credential=" + request.Credentials.AccessKeyID + "/" + scope +
		", SignedHeaders=" + strings.Join(names, ";") + ", Signature=" + signature
	return headers, nil
}

// spacesTogether finds runs of spaces and tabs in a header value.
var spacesTogether = regexp.MustCompile(`[ \t]+`)

// urlHost is what a URL object's host is in the reference: the host in lowercase, with the port only when it isn't
// the scheme's own (443 for https, 80 for http).
func urlHost(address *url.URL) string {
	host := sigcore.ASCIILower(address.Host)
	port := address.Port()
	if (address.Scheme == "https" && port == "443") || (address.Scheme == "http" && port == "80") {
		host = strings.TrimSuffix(host, ":"+port)
	}
	return host
}

// urlPath is the URL's path as written ("/" when there is none).
func urlPath(address *url.URL) string {
	path := address.EscapedPath()
	if path == "" {
		return "/"
	}
	return path
}

// canonicalQuery reads the query as URLSearchParams does (pairs split at "&", "+" as a space, %XX decoded), writes
// each name and value with encodeURIComponent, and sorts the pairs.
func canonicalQuery(raw string) string {
	var pairs []string
	for _, piece := range strings.Split(raw, "&") {
		if piece == "" {
			continue
		}
		name, value, _ := strings.Cut(piece, "=")
		pairs = append(pairs, encodeURIComponent(formDecode(name))+"="+encodeURIComponent(formDecode(value)))
	}
	sort.Strings(pairs)
	return strings.Join(pairs, "&")
}

// formDecode is "+" as a space and %XX decoded; text that doesn't decode is kept as it is.
func formDecode(text string) string {
	decoded, err := url.QueryUnescape(text)
	if err != nil {
		return strings.ReplaceAll(text, "+", " ")
	}
	return decoded
}

// readAWSCredentials reads credentials out of an AWS answer: AccessKeyId, SecretAccessKey, Token or
// SessionToken, and Expiration (a time, or seconds since 1970). The expiry is NaN when it isn't given.
func readAWSCredentials(value any) (AWSCredentials, float64, error) {
	item, _ := value.(map[string]any)
	id, hasID := stringField(item, "AccessKeyId")
	secret, hasSecret := stringField(item, "SecretAccessKey")
	if !hasID || !hasSecret {
		return AWSCredentials{}, 0, vaultError("AWS returned no credentials")
	}
	found := AWSCredentials{AccessKeyID: id, SecretAccessKey: secret}
	token := item["Token"]
	if token == nil {
		token = item["SessionToken"]
	}
	if text, ok := token.(string); ok {
		found.SessionToken = text
	}
	expires := math.NaN()
	switch expiration := item["Expiration"].(type) {
	case string:
		if when, err := time.Parse(time.RFC3339Nano, expiration); err == nil {
			expires = float64(when.UnixMilli())
		}
	case float64:
		expires = expiration * 1000
	}
	return found, expires, nil
}

// awsDomain is the domain of AWS's services for a region: the China regions have their own.
func awsDomain(region string) string {
	if strings.HasPrefix(region, "cn-") {
		return "amazonaws.com.cn"
	}
	return "amazonaws.com"
}

// awsCredentials finds AWS credentials where the process runs, the first that applies: the environment (Lambda
// and plain keys), a web identity token (EKS), the container credentials address (ECS, Fargate, EKS Pod
// Identity), then the instance metadata service (EC2). They are kept until five minutes before they run out.
func awsCredentials(s *seams, region string) func(ctx context.Context) (AWSCredentials, error) {
	cache := newTokenCache(s, 300_000, func(ctx context.Context) (AWSCredentials, float64, error) {
		hour := float64(s.nowMillis() + 3_600_000)
		orHour := func(found AWSCredentials, expires float64, err error) (AWSCredentials, float64, error) {
			if err == nil && math.IsNaN(expires) {
				expires = hour
			}
			return found, expires, err
		}
		id, hasID := s.env("AWS_ACCESS_KEY_ID")
		secret, hasSecret := s.env("AWS_SECRET_ACCESS_KEY")
		if hasID && hasSecret && id != "" {
			value := AWSCredentials{AccessKeyID: id, SecretAccessKey: secret}
			if token, ok := s.env("AWS_SESSION_TOKEN"); ok && token != "" {
				value.SessionToken = token
			}
			return value, hour, nil
		}
		tokenFile, hasTokenFile := s.env("AWS_WEB_IDENTITY_TOKEN_FILE")
		roleARN, hasRole := s.env("AWS_ROLE_ARN")
		if hasTokenFile && hasRole {
			return orHour(awsWebIdentity(ctx, s, region, tokenFile, roleARN))
		}
		full, hasFull := s.env("AWS_CONTAINER_CREDENTIALS_FULL_URI")
		relative, hasRelative := s.env("AWS_CONTAINER_CREDENTIALS_RELATIVE_URI")
		if hasFull || hasRelative {
			address := full
			if !hasFull {
				address = "http://169.254.170.2" + relative
			}
			return orHour(awsContainer(ctx, s, address))
		}
		return orHour(awsInstance(ctx, s))
	})
	return cache.get
}

// awsWebIdentity exchanges a web identity token for credentials at STS. The token goes in the body of a POST, as
// AWS's own clients send it: an address is what proxies and logs keep.
func awsWebIdentity(ctx context.Context, s *seams, region, tokenFile, roleARN string) (AWSCredentials, float64, error) {
	text, err := s.readText(tokenFile, "the AWS web identity token file")
	if err != nil {
		return AWSCredentials{}, 0, err
	}
	form := "Action=AssumeRoleWithWebIdentity&Version=2011-06-15&RoleSessionName=clikgate-signing&RoleArn=" +
		encodeURIComponent(roleARN) + "&WebIdentityToken=" + encodeURIComponent(jsTrim(text))
	got, err := s.send(ctx, outgoing{
		method:  "POST",
		url:     "https://sts." + region + "." + awsDomain(region) + "/",
		headers: map[string]string{"Accept": "application/json", "Content-Type": "application/x-www-form-urlencoded"},
		body:    form,
		timeout: callTimeout,
		who:     "AWS sign-in",
	})
	if err != nil {
		return AWSCredentials{}, 0, err
	}
	answer, err := readAnswer(got, "AWS sign-in")
	if err != nil {
		return AWSCredentials{}, 0, err
	}
	result := objectField(objectField(answer, "AssumeRoleWithWebIdentityResponse"), "AssumeRoleWithWebIdentityResult")
	return readAWSCredentials(result["Credentials"])
}

// awsContainer asks the container credentials address, with its authorization token when there is one.
func awsContainer(ctx context.Context, s *seams, address string) (AWSCredentials, float64, error) {
	headers := map[string]string{}
	token, hasToken := s.env("AWS_CONTAINER_AUTHORIZATION_TOKEN")
	if file, ok := s.env("AWS_CONTAINER_AUTHORIZATION_TOKEN_FILE"); ok {
		text, err := s.readText(file, "the AWS container authorization token file")
		if err != nil {
			return AWSCredentials{}, 0, err
		}
		token, hasToken = jsTrim(text), true
	}
	if hasToken && token != "" {
		headers["Authorization"] = token
	}
	const who = "the AWS container credentials address"
	got, err := s.send(ctx, outgoing{method: "GET", url: address, headers: headers, timeout: metadataTimeout, who: who})
	if err != nil {
		return AWSCredentials{}, 0, err
	}
	answer, err := readAnswer(got, who)
	if err != nil {
		return AWSCredentials{}, 0, err
	}
	return readAWSCredentials(answer)
}

// awsInstance asks the EC2 instance metadata service (version 2: a session token first, sent in a header).
func awsInstance(ctx context.Context, s *seams) (AWSCredentials, float64, error) {
	const metadata = "http://169.254.169.254/latest"
	const who = "the AWS instance metadata service"
	// Outside AWS there is no metadata service at all: that is "no credentials", not a network problem
	missing := vaultError("no AWS credentials were found for the key vault")
	session, err := s.send(ctx, outgoing{method: "PUT", url: metadata + "/api/token", headers: map[string]string{"X-aws-ec2-metadata-token-ttl-seconds": "21600"}, timeout: instanceTimeout, who: who})
	if err != nil || session.status != 200 {
		return AWSCredentials{}, 0, missing
	}
	header := map[string]string{"X-aws-ec2-metadata-token": jsTrim(string(session.body))}
	role, err := s.send(ctx, outgoing{method: "GET", url: metadata + "/meta-data/iam/security-credentials/", headers: header, timeout: instanceTimeout, who: who})
	if err != nil {
		return AWSCredentials{}, 0, err
	}
	if role.status != 200 {
		return AWSCredentials{}, 0, missing
	}
	name, _, _ := strings.Cut(string(role.body), "\n")
	got, err := s.send(ctx, outgoing{method: "GET", url: metadata + "/meta-data/iam/security-credentials/" + encodeURIComponent(jsTrim(name)), headers: header, timeout: instanceTimeout, who: who})
	if err != nil {
		return AWSCredentials{}, 0, err
	}
	answer, err := readAnswer(got, who)
	if err != nil {
		return AWSCredentials{}, 0, err
	}
	return readAWSCredentials(answer)
}

// localEndpoint is a plain http address on this machine: the only http allowed for AWS_ENDPOINT_URL_KMS.
var localEndpoint = regexp.MustCompile(`^http://(localhost|127\.0\.0\.1|\[::1\])(:[0-9]+)?(/|$)`)

// awsKMSKey is the signing key for an AWS KMS key. It reads the key's public half now, once.
func awsKMSKey(ctx context.Context, reference sigcore.VaultReference, role sigcore.KeyRole, s *seams, credentials func(ctx context.Context) (AWSCredentials, error)) (sigcore.SigningKey, error) {
	custom, _ := s.env("AWS_ENDPOINT_URL_KMS")
	// An endpoint of one's own (a VPC endpoint) is https; plain http only for a stand-in on this machine
	if custom != "" && !strings.HasPrefix(custom, "https://") && !localEndpoint.MatchString(custom) {
		return nil, vaultError("AWS_ENDPOINT_URL_KMS must be an https address")
	}
	address := custom
	if address == "" {
		domain := "amazonaws.com"
		if reference.Partition == "aws-cn" {
			domain = "amazonaws.com.cn"
		}
		address = "https://kms." + reference.Region + "." + domain + "/"
	}
	call := func(ctx context.Context, target string, body any) (map[string]any, error) {
		text := jsonBody(body)
		found, err := credentials(ctx)
		if err != nil {
			return nil, err
		}
		headers, err := SignAWSRequest(AWSRequest{
			Method:      "POST",
			URL:         address,
			Headers:     map[string]string{"content-type": "application/x-amz-json-1.1", "x-amz-target": "TrentService." + target},
			Body:        text,
			Region:      reference.Region,
			Service:     "kms",
			Credentials: found,
			Now:         s.now(),
		})
		if err != nil {
			return nil, err
		}
		got, err := s.send(ctx, outgoing{method: "POST", url: address, headers: headers, body: text, timeout: callTimeout, who: "AWS KMS"})
		if err != nil {
			return nil, err
		}
		return readAnswer(got, "AWS KMS")
	}
	info, err := call(ctx, "GetPublicKey", struct {
		KeyID string `json:"KeyId"`
	}{reference.KeyID})
	if err != nil {
		return nil, err
	}
	var algorithm sigcore.KeyAlgorithm
	switch info["KeySpec"] {
	case "ECC_NIST_EDWARDS25519":
		algorithm = sigcore.Ed25519
	case "ECC_NIST_P256":
		algorithm = sigcore.P256
	}
	if algorithm == "" || info["KeyUsage"] != "SIGN_VERIFY" {
		return nil, vaultError("the AWS KMS key must be a signing key: ECC_NIST_EDWARDS25519 or ECC_NIST_P256 with the usage SIGN_VERIFY")
	}
	key, err := sigcore.ReadSPKI(fromBase64(info["PublicKey"]))
	if err != nil {
		return nil, vaultError(err.Error())
	}
	if key.Algorithm != algorithm {
		return nil, vaultError("the AWS KMS key's public key doesn't match its key spec")
	}
	messageType, signingAlgorithm := "RAW", "ED25519_SHA_512"
	if algorithm == sigcore.P256 {
		messageType, signingAlgorithm = "DIGEST", "ECDSA_SHA_256"
	}
	return newVaultKey(sigcore.VaultAWS, role, algorithm, key.Bytes, func(ctx context.Context, message []byte) (sigcore.VaultAnswer, error) {
		// Ed25519: the raw signing input (far below KMS's 4,096-byte limit). P-256: its SHA-256, as a digest
		answer, err := call(ctx, "Sign", struct {
			KeyID            string `json:"KeyId"`
			Message          string `json:"Message"`
			MessageType      string `json:"MessageType"`
			SigningAlgorithm string `json:"SigningAlgorithm"`
		}{reference.KeyID, base64Std(message), messageType, signingAlgorithm})
		if err != nil {
			return sigcore.VaultAnswer{}, err
		}
		return sigcore.VaultAnswer{Signature: fromBase64(answer["Signature"]), DER: algorithm == sigcore.P256}, nil
	})
}

package api

// Client holds every generated resource. clikgate.New makes one for each clikgate.Client (client.API).
//
// The generator replaces this file's resources; until then the client has none.
type Client struct {
	r Requester
}

// NewClient makes the generated layer over a Requester. The clikgate package calls it; you don't need to.
func NewClient(r Requester) *Client {
	return &Client{r: r}
}

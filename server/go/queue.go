package clikgate

// goalQueue is the background queue of goals. (Placeholder: replaced by the background sender.)
type goalQueue struct{}

func newGoalQueue(c *Client) *goalQueue { return &goalQueue{} }

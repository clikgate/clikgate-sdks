package seam

import (
	"context"
	"regexp"
	"sync"
)

// Notes keeps what a provider connector says about its outcome for this server's own log: a status and a code, never a
// provider's text. It travels with the context of a send function, so that an outcome stays a plain value.
type Notes struct {
	mu      sync.Mutex
	outcome any
	note    string
}

type notesKey struct{}

var noteShape = regexp.MustCompile(`^[a-z_]{1,20}: [A-Za-z0-9_. -]{1,100}$`)

// WithNotes gives a context that takes a note, and where the note goes.
//
//	ctx, notes := seam.WithNotes(ctx)
func WithNotes(ctx context.Context) (context.Context, *Notes) {
	notes := &Notes{}
	return context.WithValue(ctx, notesKey{}, notes), notes
}

// Note leaves a note on an outcome, a comparable value. One that doesn't have the shape of a note is left out.
//
//	seam.Note(ctx, outcome, "twilio: 400 21610")
func Note(ctx context.Context, outcome any, note string) {
	notes, _ := ctx.Value(notesKey{}).(*Notes)
	if notes == nil || !noteShape.MatchString(note) {
		return
	}
	notes.mu.Lock()
	defer notes.mu.Unlock()
	notes.outcome, notes.note = outcome, note
}

// Of is the last note, when it was left on this outcome; else "".
//
//	notes.Of(outcome) // "twilio: 400 21610"
func (n *Notes) Of(outcome any) string {
	n.mu.Lock()
	defer n.mu.Unlock()
	if n.note == "" || n.outcome != outcome {
		return ""
	}
	return n.note
}

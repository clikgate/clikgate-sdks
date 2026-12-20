package clikgate

// The models of the Customer Trail's tags and manual groups, and of question answers (SPEC 35.2). Each keeps the JSON the
// API sent (RawJSON), and json.Marshal gives it back. A count of 1 to 9 people with a tag or
// behind an answer is never shown: it is nil ("Fewer than 10"). A group's size is always the exact number.

// GroupMembersChange is the result of Segments.AddMembers and RemoveMembers.
type GroupMembersChange struct {
	rawObject
	Object string `json:"object"`
	// Changed is how many were added (or removed) now.
	Changed int64 `json:"changed"`
	// Unchanged is how many were already in the group (or not in it).
	Unchanged int64 `json:"unchanged"`
	// NotFound is how many IDs have no customer in the Customer Trail.
	NotFound int64 `json:"not_found"`
	// Size is the members now: always the exact number.
	Size     *int64 `json:"size"`
	SizeText string `json:"size_text"`
	Livemode bool   `json:"livemode"`
}

// UnmarshalJSON reads the change and keeps its JSON as it was sent.
func (m *GroupMembersChange) UnmarshalJSON(b []byte) error {
	type plain GroupMembersChange
	return readModel(b, (*plain)(m), &m.rawObject)
}

// MarshalJSON gives the change back as the API sent it.
func (m GroupMembersChange) MarshalJSON() ([]byte, error) {
	type plain GroupMembersChange
	return writeModel(m.rawObject, plain(m))
}

// QuestionAnswer is one answer to a question block of an in-app message.
type QuestionAnswer struct {
	rawObject
	Object string `json:"object"`
	// ID is qan_….
	ID string `json:"id"`
	// MessageID is the message (iam_…).
	MessageID string `json:"message_id"`
	// QuestionID is the question block's ID inside the message.
	QuestionID string `json:"question_id"`
	// OptionIDs are the chosen options (single or multiple choice); empty otherwise.
	OptionIDs []string `json:"option_ids"`
	// Rating is 1 to 5 for a rating question, else nil.
	Rating *int64 `json:"rating"`
	// Text is a short-text answer, masked ([phone], [email], [number]); nil when your key may not see it.
	Text *string `json:"text"`
	// Skipped is true when the person skipped this (optional) question.
	Skipped bool `json:"skipped"`
	// Channel is inapp or web.
	Channel string `json:"channel"`
	// Customer is the Customer Trail ID (ctm_…) when the person has one.
	Customer string `json:"customer"`
	// CustomerID is your customer ID; "" for anonymous people and in private mode.
	CustomerID string `json:"customer_id"`
	AnsweredAt string `json:"answered_at"`
	Livemode   bool   `json:"livemode"`
}

// UnmarshalJSON reads the answer and keeps its JSON as it was sent.
func (m *QuestionAnswer) UnmarshalJSON(b []byte) error {
	type plain QuestionAnswer
	return readModel(b, (*plain)(m), &m.rawObject)
}

// MarshalJSON gives the answer back as the API sent it.
func (m QuestionAnswer) MarshalJSON() ([]byte, error) {
	type plain QuestionAnswer
	return writeModel(m.rawObject, plain(m))
}

// QuestionAnswerPage is one page of question answers, newest first.
type QuestionAnswerPage struct {
	rawObject
	Object     string            `json:"object"`
	Data       []*QuestionAnswer `json:"data"`
	HasMore    bool              `json:"has_more"`
	NextCursor string            `json:"next_cursor"`
}

// UnmarshalJSON reads the page and keeps its JSON as it was sent.
func (m *QuestionAnswerPage) UnmarshalJSON(b []byte) error {
	type plain QuestionAnswerPage
	return readModel(b, (*plain)(m), &m.rawObject)
}

// MarshalJSON gives the page back as the API sent it.
func (m QuestionAnswerPage) MarshalJSON() ([]byte, error) {
	type plain QuestionAnswerPage
	return writeModel(m.rawObject, plain(m))
}

// OptionResult is the count and share of one option (or of one rating, OptionID "1" to "5").
type OptionResult struct {
	OptionID string `json:"option_id"`
	// Count is nil when fewer than 10 (or withheld).
	Count *int64 `json:"count"`
	// CountText is "1,204", "Fewer than 10" or "Hidden".
	CountText string `json:"count_text"`
	// Share is the share of the question's responses, 0 to 1; nil with Count.
	Share *float64 `json:"share"`
	// Withheld is true when the count is hidden only so that a small group can't be worked out by subtraction
	// (it may be 10 or more).
	Withheld bool `json:"withheld"`
}

// AnonymousQuestionResult counts the answers from people Clikgate doesn't know: totals only, never their words.
type AnonymousQuestionResult struct {
	Responses         *int64         `json:"responses"`
	ResponsesText     string         `json:"responses_text"`
	ResponsesWithheld bool           `json:"responses_withheld"`
	Skipped           *int64         `json:"skipped"`
	Options           []OptionResult `json:"options"`
	Ratings           []OptionResult `json:"ratings"`
}

// QuestionResult is one question's results.
type QuestionResult struct {
	QuestionID string `json:"question_id"`
	// Responses is the people who answered (not skipped); nil when fewer than 10.
	Responses         *int64 `json:"responses"`
	ResponsesText     string `json:"responses_text"`
	ResponsesWithheld bool   `json:"responses_withheld"`
	Skipped           *int64 `json:"skipped"`
	// Options are the choice questions' results.
	Options []OptionResult `json:"options"`
	// AverageRating is set for rating questions when 10 or more answered.
	AverageRating *float64 `json:"average_rating"`
	// Ratings are the rating questions' results, OptionID "1" to "5".
	Ratings []OptionResult `json:"ratings"`
	// TextAnswers is, for short-text questions, the answers with text; nil when fewer than 10.
	TextAnswers *int64                  `json:"text_answers"`
	Anonymous   AnonymousQuestionResult `json:"anonymous"`
}

// QuestionSummary is the results of a message's questions.
type QuestionSummary struct {
	rawObject
	Object    string `json:"object"`
	MessageID string `json:"message_id"`
	// People is the people who answered at least one question; nil when fewer than 10.
	People     *int64           `json:"people"`
	PeopleText string           `json:"people_text"`
	Questions  []QuestionResult `json:"questions"`
	// AnonymousReveals is the reveals by people Clikgate doesn't know; nil when 1 to 9.
	AnonymousReveals *int64 `json:"anonymous_reveals"`
	Livemode         bool   `json:"livemode"`
}

// UnmarshalJSON reads the summary and keeps its JSON as it was sent.
func (m *QuestionSummary) UnmarshalJSON(b []byte) error {
	type plain QuestionSummary
	return readModel(b, (*plain)(m), &m.rawObject)
}

// MarshalJSON gives the summary back as the API sent it.
func (m QuestionSummary) MarshalJSON() ([]byte, error) {
	type plain QuestionSummary
	return writeModel(m.rawObject, plain(m))
}

// TagCount is one tag in use and how many customers have it (Customers nil when fewer than 10).
type TagCount struct {
	Tag       string `json:"tag"`
	Customers *int64 `json:"customers"`
	// CustomersText is "1,204 customers" or "Fewer than 10".
	CustomersText string `json:"customers_text"`
}

// TagList is the tags in use, most used first (up to 200).
type TagList struct {
	rawObject
	Object string     `json:"object"`
	Data   []TagCount `json:"data"`
}

// UnmarshalJSON reads the list and keeps its JSON as it was sent.
func (m *TagList) UnmarshalJSON(b []byte) error {
	type plain TagList
	return readModel(b, (*plain)(m), &m.rawObject)
}

// MarshalJSON gives the list back as the API sent it.
func (m TagList) MarshalJSON() ([]byte, error) {
	type plain TagList
	return writeModel(m.rawObject, plain(m))
}

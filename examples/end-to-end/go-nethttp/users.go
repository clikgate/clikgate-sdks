package main

import (
	"crypto/pbkdf2"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"strings"
	"sync"
	"time"
)

// AppUser is a user of your app, as your own database stores it.
type AppUser struct {
	// ID is your own user ID: the same string goes to Clikgate as the customer ID, in the app and on the server.
	ID    string `json:"id"`
	Email string `json:"email"`
	// CreatedAt is when the account was created. Clikgate uses it to tell existing customers from new ones.
	CreatedAt time.Time `json:"createdAt"`
}

type storedUser struct {
	AppUser
	passwordHash string
}

// UserStore holds users and sessions in memory, so the sample runs with nothing else installed.
// In your app this is your database (a users table) and your existing session or token handling.
type UserStore struct {
	mu             sync.Mutex
	usersByEmail   map[string]*storedUser
	usersByID      map[string]*storedUser
	userIDsSession map[string]string
}

// NewUserStore makes an empty store.
func NewUserStore() *UserStore {
	return &UserStore{usersByEmail: map[string]*storedUser{}, usersByID: map[string]*storedUser{}, userIDsSession: map[string]string{}}
}

// Create makes the account, or returns false when the email is taken.
func (s *UserStore) Create(email, password string) (AppUser, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if _, taken := s.usersByEmail[email]; taken {
		return AppUser{}, false
	}
	user := &storedUser{
		AppUser:      AppUser{ID: "user_" + rand.Text(), Email: email, CreatedAt: time.Now().UTC()},
		passwordHash: hashPassword(password),
	}
	s.usersByEmail[email] = user
	s.usersByID[user.ID] = user
	return user.AppUser, true
}

// SignIn is your own sign-in check: the user when the email and password match.
func (s *UserStore) SignIn(email, password string) (AppUser, bool) {
	s.mu.Lock()
	user, ok := s.usersByEmail[email]
	s.mu.Unlock()
	if !ok || !passwordMatches(password, user.passwordHash) {
		return AppUser{}, false
	}
	return user.AppUser, true
}

// StartSession returns a new access token for the user.
func (s *UserStore) StartSession(user AppUser) string {
	accessToken := rand.Text()
	s.mu.Lock()
	defer s.mu.Unlock()
	s.userIDsSession[accessToken] = user.ID
	return accessToken
}

// FindBySession is the user an access token belongs to.
func (s *UserStore) FindBySession(accessToken string) (AppUser, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	user, ok := s.usersByID[s.userIDsSession[accessToken]]
	if !ok {
		return AppUser{}, false
	}
	return user.AppUser, true
}

// Salted PBKDF2 hashes, so even the sample never keeps a plain password. Use your framework's own.
const passwordIterations = 600_000

func hashPassword(password string) string {
	salt := make([]byte, 16)
	_, _ = rand.Read(salt)
	key, _ := pbkdf2.Key(sha256.New, password, salt, passwordIterations, 32)
	return base64.StdEncoding.EncodeToString(salt) + ":" + base64.StdEncoding.EncodeToString(key)
}

func passwordMatches(password, stored string) bool {
	saltText, hashText, _ := strings.Cut(stored, ":")
	salt, err1 := base64.StdEncoding.DecodeString(saltText)
	hash, err2 := base64.StdEncoding.DecodeString(hashText)
	if err1 != nil || err2 != nil {
		return false
	}
	key, err := pbkdf2.Key(sha256.New, password, salt, passwordIterations, 32)
	return err == nil && subtle.ConstantTimeCompare(key, hash) == 1
}

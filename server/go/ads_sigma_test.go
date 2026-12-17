package clikgate

import "testing"

// A capital sigma lowercases as JavaScript and Python lowercase it: ς at the end of a word, σ elsewhere.
func TestHashForAdsLowercasesAFinalSigmaAsTheOtherSDKsDo(t *testing.T) {
	cases := map[string]string{
		"ΟΔΟΣ@EXAMPLE.COM":     "οδος@example.com",
		"ΣΑΣ.ΒΑΣ@EXAMPLE.GR":   "σασ.βας@example.gr",
		"Σ@EXAMPLE.COM":        "σ@example.com",
		"İSTANBUL@EXAMPLE.COM": "i̇stanbul@example.com",
		"İΣ@EXAMPLE.COM":       "i̇ς@example.com",
	}
	for email, lowered := range cases {
		hashed, err := HashForAds(email, "")
		if err != nil || hashed.HashedEmail != sha256Hex(lowered) {
			t.Errorf("%s doesn't hash as %s", email, lowered)
		}
	}
}

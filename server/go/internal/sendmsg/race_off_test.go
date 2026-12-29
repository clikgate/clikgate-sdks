//go:build !race

package sendmsg

// raceDetector says the tests run under the race detector, which makes this package about twenty times slower.
const raceDetector = false

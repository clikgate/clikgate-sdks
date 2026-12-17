module example.com/clikgate-end-to-end-go

go 1.24

require github.com/clikgate/clikgate-go v1.0.0

// Builds against the SDK in this repository, so the sample works before a version is published. At release, remove
// this line and run go mod tidy.
replace github.com/clikgate/clikgate-go => ../../../server/go

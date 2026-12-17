package sigcore

import (
	"io/fs"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// Every file of the signing vectors is run by a Go test: a file no test names fails here.
func TestEveryVectorFileIsRun(t *testing.T) {
	entries, err := os.ReadDir(vectorDir)
	if err != nil {
		t.Fatal("cannot list the vector files")
	}
	var tests strings.Builder
	root := filepath.Join("..", "..", "..") // server/go
	_ = filepath.WalkDir(root, func(path string, d fs.DirEntry, err error) error {
		if err == nil && !d.IsDir() && strings.HasSuffix(path, "_test.go") && !strings.HasSuffix(path, "vector_files_test.go") {
			data, _ := os.ReadFile(path)
			tests.Write(data)
		}
		return nil
	})
	all := tests.String()
	for _, entry := range entries {
		name := entry.Name()
		if strings.HasSuffix(name, ".json") && !strings.Contains(all, `"`+name+`"`) {
			t.Errorf("no Go test runs %s", name)
		}
	}
}

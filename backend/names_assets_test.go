package main

import (
	"bytes"
	"io/fs"
	"net/http"
	"net/http/httptest"
	"testing"
	"testing/fstest"

	altshiftMux "github.com/altshiftab/utils_go/pkg/http/mux"
	muxTesting "github.com/altshiftab/utils_go/pkg/http/mux/testing"
)

func fakeNamesAssets(omit string) fstest.MapFS {
	assets := fstest.MapFS{}
	for _, name := range []string{"names.txt", "names.txt.br", "names.txt.gz"} {
		if name != omit {
			assets[namesAssetsDirectory+"/"+name] = &fstest.MapFile{Data: []byte("contents of " + name)}
		}
	}
	return assets
}

func TestNamesAssetEndpoints(t *testing.T) {
	t.Parallel()

	endpoints, err := newNamesAssetEndpoints(fakeNamesAssets(""))
	if err != nil {
		t.Fatalf("new names asset endpoints: %v", err)
	}

	server := httptest.NewServer(altshiftMux.New(endpoints...))
	t.Cleanup(server.Close)

	testCases := []struct {
		name            string
		acceptEncoding  string
		expectedHeaders [][2]string
		expectedBody    string
	}{
		{
			name:            "identity",
			acceptEncoding:  "identity",
			expectedHeaders: [][2]string{{"Content-Type", "text/plain; charset=utf-8"}, {"Cache-Control", "no-cache"}, {"X-Robots-Tag", "noindex"}},
			expectedBody:    "contents of names.txt",
		},
		{
			name:            "brotli",
			acceptEncoding:  "br",
			expectedHeaders: [][2]string{{"Content-Type", "text/plain; charset=utf-8"}, {"Content-Encoding", "br"}},
			expectedBody:    "contents of names.txt.br",
		},
		{
			name:            "gzip",
			acceptEncoding:  "gzip",
			expectedHeaders: [][2]string{{"Content-Type", "text/plain; charset=utf-8"}, {"Content-Encoding", "gzip"}},
			expectedBody:    "contents of names.txt.gz",
		},
	}
	for _, testCase := range testCases {
		t.Run(testCase.name, func(t *testing.T) {
			t.Parallel()

			muxTesting.TestArgs(t, &muxTesting.Args{
				Method:             http.MethodGet,
				Path:               "/data/names.txt",
				Headers:            [][2]string{{"Accept-Encoding", testCase.acceptEncoding}},
				ExpectedStatusCode: http.StatusOK,
				ExpectedHeaders:    testCase.expectedHeaders,
				ExpectedBody:       []byte(testCase.expectedBody),
			}, server.URL)
		})
	}
}

func TestNewNamesAssetEndpointsErrors(t *testing.T) {
	t.Parallel()

	testCases := []struct {
		name   string
		assets fs.FS
	}{
		{name: "no assets", assets: nil},
		{name: "no brotli encoding", assets: fakeNamesAssets("names.txt.br")},
		{name: "no gzip encoding", assets: fakeNamesAssets("names.txt.gz")},
		{name: "no file", assets: fakeNamesAssets("names.txt")},
	}
	for _, testCase := range testCases {
		t.Run(testCase.name, func(t *testing.T) {
			t.Parallel()
			if _, err := newNamesAssetEndpoints(testCase.assets); err == nil {
				t.Error("expected an error, got nil")
			}
		})
	}
}

// TestEmbeddedNamesAssets checks the build the binary carries: the file cmd/names_data writes, in the
// format the page reads, with the encodings the Makefile builds beside it.
func TestEmbeddedNamesAssets(t *testing.T) {
	t.Parallel()

	endpoints, err := newNamesAssetEndpoints(namesAssets)
	if err != nil {
		t.Fatalf("new names asset endpoints: %v", err)
	}
	if len(endpoints) != 1 {
		t.Fatalf("%d endpoints, want 1", len(endpoints))
	}

	data := endpoints[0].StaticContent.Data
	if !bytes.HasPrefix(data, []byte("#names 1\n")) {
		t.Errorf("the embedded names begin %q", data[:min(len(data), 20)])
	}
}

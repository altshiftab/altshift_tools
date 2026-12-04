package main

import (
	"embed"
	"io/fs"

	endpointPkg "github.com/altshiftab/utils_go/pkg/http/mux/types/endpoint"
	"github.com/altshiftab/utils_go/pkg/http/mux/types/response"
)

// The /namn page searches the name statistics in the browser, so that no name searched for is ever
// sent here: it fetches all of them, the same file for everyone, from a fixed name.
// cmd/names_data writes the file into names_assets, and the Makefile builds its brotli and gzip
// encodings beside it.
//
//go:embed names_assets
var namesAssets embed.FS

const (
	namesAssetsDirectory = "names_assets"
	namesAssetsPath      = "/data/"
)

var namesAssetSet = &precompressedAssets{
	description: "names asset",
	directory:   namesAssetsDirectory,
	path:        namesAssetsPath,
	// The name stays when a year's figures are added.
	cacheControl: revalidatedCacheControl,
	assets: []*precompressedAsset{
		{
			name:        "names.txt",
			contentType: "text/plain; charset=utf-8",
			// The page is what is meant to be found; the list behind it is not a page of its own.
			headers: []*response.HeaderEntry{{Name: "X-Robots-Tag", Value: "noindex"}},
		},
	},
}

func newNamesAssetEndpoints(assets fs.FS) ([]*endpointPkg.Endpoint, error) {
	return namesAssetSet.endpoints(assets)
}

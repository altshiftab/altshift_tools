package main

import (
	"embed"
	"io/fs"

	endpointPkg "github.com/altshiftab/utils_go/pkg/http/mux/types/endpoint"
	"github.com/altshiftab/utils_go/pkg/http/mux/types/response"
)

// The /http-headers page analyses what is pasted into it in the browser, so that cookies, session
// ids and internal host names never leave it: the analysis is altshift_web_security compiled to
// WebAssembly, run in a worker. The worker, the Go runtime glue it loads and the module are served
// here rather than as static content from frontend/dist: the static-content generator has no
// mapping for .wasm, and the page must know the worker's URL, which a content-hashed name would hide.
// The Makefile builds them into http_headers_assets, each beside its brotli and gzip encodings.
//
//go:embed http_headers_assets
var httpHeadersAssets embed.FS

const (
	httpHeadersAssetsDirectory = "http_headers_assets"
	// httpHeadersAssetsPath is where the worker is served from, and so where the names it loads
	// beside it resolve to.
	httpHeadersAssetsPath = "/analysis/http_headers/"

	javascriptContentType = "text/javascript"

	// The names are fixed, so a browser revalidates rather than keeps a stale copy.
	httpHeadersAssetsCacheControl = revalidatedCacheControl

	// A worker takes its policy from its own script's response, not the page's. It loads the glue
	// beside it, fetches the module and compiles it, and needs nothing else; compiling is what the
	// page's own policy does not allow, which is why the analysis runs here.
	httpHeadersWorkerContentSecurityPolicy = "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; " +
		"connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"
)

var httpHeadersAssetList = []*precompressedAsset{
	{
		name:        "worker.js",
		contentType: javascriptContentType,
		headers: []*response.HeaderEntry{
			// Both are document defaults, which the mux keeps from a response unless it is told to
			// overwrite them.
			{Name: "Content-Security-Policy", Value: httpHeadersWorkerContentSecurityPolicy, Overwrite: true},
			// A dedicated worker of a cross-origin isolated document must be isolated too, or it does
			// not start.
			{Name: "Cross-Origin-Embedder-Policy", Value: "require-corp", Overwrite: true},
		},
	},
	{name: "wasm_exec.js", contentType: javascriptContentType},
	// The type is what lets the worker compile the module as it streams in.
	{name: "http_headers.wasm", contentType: "application/wasm"},
}

var httpHeadersAssetSet = &precompressedAssets{
	description:  "http headers asset",
	directory:    httpHeadersAssetsDirectory,
	path:         httpHeadersAssetsPath,
	cacheControl: httpHeadersAssetsCacheControl,
	assets:       httpHeadersAssetList,
}

// newHttpHeadersAssetEndpoints serves the analysis assets in assets, which holds them under
// http_headers_assets as the Makefile builds them.
func newHttpHeadersAssetEndpoints(assets fs.FS) ([]*endpointPkg.Endpoint, error) {
	return httpHeadersAssetSet.endpoints(assets)
}

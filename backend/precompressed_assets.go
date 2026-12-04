package main

import (
	"fmt"
	"io/fs"
	"net/http"
	"slices"
	"time"

	altshiftErrors "github.com/altshiftab/utils_go/pkg/errors"
	"github.com/altshiftab/utils_go/pkg/errors/types/empty_error"
	"github.com/altshiftab/utils_go/pkg/errors/types/nil_error"
	endpointPkg "github.com/altshiftab/utils_go/pkg/http/mux/types/endpoint"
	"github.com/altshiftab/utils_go/pkg/http/mux/types/endpoint/static_content"
	"github.com/altshiftab/utils_go/pkg/http/mux/types/response"
	muxUtils "github.com/altshiftab/utils_go/pkg/http/mux/utils"
	altshiftHttpUtils "github.com/altshiftab/utils_go/pkg/http/utils"
)

// Assets the Makefile builds beside their brotli and gzip encodings and the service embeds, served
// from fixed names: the static-content generator would give them content-hashed names the pages
// could not know, and has no mapping for some of them. Compressing a large asset at the best brotli
// quality takes seconds, so it is done once, at build time, rather than at every instance's start.

const (
	acceptEncodingHeaderName = "Accept-Encoding"

	// revalidatedCacheControl is for an asset whose name stays when it changes: a browser revalidates
	// rather than keeps a stale copy.
	revalidatedCacheControl = "no-cache"
)

// precompressedEncodings are the encodings each asset is built beside, by their file extension.
var precompressedEncodings = []struct {
	contentEncoding string
	extension       string
}{
	{contentEncoding: "br", extension: ".br"},
	{contentEncoding: "gzip", extension: ".gz"},
}

type precompressedAsset struct {
	name        string
	contentType string
	headers     []*response.HeaderEntry
}

// precompressedAssets are assets built into one directory and served under one path.
type precompressedAssets struct {
	// description names the assets in errors.
	description string
	// directory is where they are in the embedded file system.
	directory string
	// path is where they are served from.
	path string
	// cacheControl is the same for all of them.
	cacheControl string
	assets       []*precompressedAsset
}

// endpoints serves the assets in files, which holds them under the set's directory.
func (set *precompressedAssets) endpoints(files fs.FS) ([]*endpointPkg.Endpoint, error) {
	if files == nil {
		return nil, altshiftErrors.NewWithTrace(nil_error.New("assets"))
	}

	lastModified := time.Now().UTC().Format(http.TimeFormat)

	endpoints := make([]*endpointPkg.Endpoint, 0, len(set.assets))
	for _, asset := range set.assets {
		staticContent, err := set.content(files, asset, lastModified)
		if err != nil {
			return nil, fmt.Errorf("content: %w", err)
		}

		endpoints = append(endpoints, &endpointPkg.Endpoint{
			Path:          set.path + asset.name,
			Method:        http.MethodGet,
			Public:        true,
			StaticContent: staticContent,
		})
	}

	return endpoints, nil
}

func (set *precompressedAssets) read(files fs.FS, name string) ([]byte, error) {
	data, err := fs.ReadFile(files, set.directory+"/"+name)
	if err != nil {
		return nil, altshiftErrors.NewWithTrace(fmt.Errorf("fs read file: %w", err), name)
	}
	if len(data) == 0 {
		return nil, altshiftErrors.NewWithTrace(empty_error.NewWithInstance(set.description, name))
	}

	return data, nil
}

func (set *precompressedAssets) content(
	files fs.FS,
	asset *precompressedAsset,
	lastModified string,
) (*static_content.StaticContent, error) {
	if asset == nil {
		return nil, altshiftErrors.NewWithTrace(nil_error.New(set.description))
	}

	data, err := set.read(files, asset.name)
	if err != nil {
		return nil, err
	}

	etag := altshiftHttpUtils.MakeStrongEtag(data)

	headers := muxUtils.MakeStaticContentHeaders(asset.contentType, set.cacheControl, etag, lastModified)
	headers = append(headers, asset.headers...)
	headers = append(headers, &response.HeaderEntry{Name: "Vary", Value: acceptEncodingHeaderName})

	contentEncodingToData := make(map[string]*static_content.StaticContentData, len(precompressedEncodings))
	for _, encoding := range precompressedEncodings {
		encodedData, err := set.read(files, asset.name+encoding.extension)
		if err != nil {
			return nil, err
		}

		// The bytes alone: the mux answers with the identity's headers whatever the encoding, adding
		// Content-Encoding, and revalidates against the identity's ETag.
		contentEncodingToData[encoding.contentEncoding] = &static_content.StaticContentData{Data: encodedData}
	}

	return &static_content.StaticContent{
		StaticContentData: static_content.StaticContentData{
			Data:         data,
			Etag:         etag,
			LastModified: lastModified,
			// Clipped, because the mux appends each response's own headers to this slice: with spare
			// capacity, two requests would write into the same backing array.
			Headers: slices.Clip(headers),
		},
		ContentEncodingToData: contentEncodingToData,
	}, nil
}

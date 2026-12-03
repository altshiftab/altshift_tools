package main

import (
	"net/http"

	endpointPkg "github.com/altshiftab/utils_go/pkg/http/mux/types/endpoint"
	"github.com/altshiftab/utils_go/pkg/http/mux/types/body_loader"
	"github.com/altshiftab/utils_go/pkg/http/mux/types/body_loader/body_setting"
	"github.com/altshiftab/utils_go/pkg/http/mux/types/response"
	"github.com/altshiftab/utils_go/pkg/http/mux/types/response_error"
)

// fingerprintLoginCheckPath is where the /fingerprint page's save-prompt check posts an empty
// request after it submits a made-up login and cancels the submission, as a single-page app's login
// sends one. Bitwarden offers to save a login a script filled in only once a POST from the page
// completes with a 2xx status, and the check is about what that offer shows the page.
const fingerprintLoginCheckPath = "/fingerprint/login-check"

// newFingerprintLoginCheckEndpoint answers the check's request with 204 and reads nothing: it takes
// no body, so the made-up login never reaches the service.
func newFingerprintLoginCheckEndpoint() *endpointPkg.Endpoint {
	return &endpointPkg.Endpoint{
		Path:       fingerprintLoginCheckPath,
		Method:     http.MethodPost,
		Public:     true,
		BodyLoader: &body_loader.Loader{Setting: body_setting.Forbidden},
		Handler: func(*http.Request, []byte) (*response.Response, *response_error.ResponseError) {
			return nil, nil
		},
	}
}

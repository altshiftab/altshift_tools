package main

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	altshiftMux "github.com/altshiftab/utils_go/pkg/http/mux"
)

func TestFingerprintLoginCheckEndpoint(t *testing.T) {
	t.Parallel()

	mux := altshiftMux.New(newFingerprintLoginCheckEndpoint())

	testCases := []struct {
		name           string
		method         string
		body           string
		fetchSite      string
		expectedStatus int
	}{
		{name: "the page's empty request", method: http.MethodPost, fetchSite: "same-origin", expectedStatus: http.StatusNoContent},
		{name: "a request carrying a body", method: http.MethodPost, body: "username=someone", fetchSite: "same-origin", expectedStatus: http.StatusRequestEntityTooLarge},
		{name: "another site's request", method: http.MethodPost, fetchSite: "cross-site", expectedStatus: http.StatusForbidden},
		{name: "a GET", method: http.MethodGet, fetchSite: "same-origin", expectedStatus: http.StatusMethodNotAllowed},
	}

	for _, testCase := range testCases {
		t.Run(testCase.name, func(t *testing.T) {
			t.Parallel()

			request := httptest.NewRequestWithContext(t.Context(), testCase.method, fingerprintLoginCheckPath, strings.NewReader(testCase.body))
			if testCase.body != "" {
				request.Header.Set("Content-Type", "application/x-www-form-urlencoded")
			}
			request.Header.Set("Sec-Fetch-Site", testCase.fetchSite)
			request.Header.Set("Sec-Fetch-Mode", "cors")
			request.Header.Set("Sec-Fetch-Dest", "empty")
			recorder := httptest.NewRecorder()
			mux.ServeHTTP(recorder, request)

			if recorder.Code != testCase.expectedStatus {
				t.Errorf("%s: got status %d, want %d (body %q)", testCase.name, recorder.Code, testCase.expectedStatus, recorder.Body.String())
			}
		})
	}
}

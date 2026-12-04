package names

import (
	"encoding/csv"
	"errors"
	"fmt"
	"io"
	"slices"
	"strconv"

	altshiftErrors "github.com/altshiftab/utils_go/pkg/errors"
	"github.com/altshiftab/utils_go/pkg/errors/types/nil_error"
)

// namnmaskinenHeader is the header of the CSV read off the CD-ROM: a name in capitals, K or M, the
// name's total for that sex, a cohort and the bearers born in it. The total is not read: it is the
// sum of the cohorts but for a few dozen names, and the page shows the sum.
var namnmaskinenHeader = []string{"name", "gender", "total", "cohort_start", "cohort_end", "count"}

var namnmaskinenSexes = map[string]Sex{"K": Female, "M": Male}

// ReadNamnmaskinen adds the bearers in the CSV read from reader to dataset.
func ReadNamnmaskinen(reader io.Reader, dataset *Dataset) error {
	if reader == nil {
		return altshiftErrors.NewWithTrace(nil_error.New("reader"))
	}
	if dataset == nil {
		return altshiftErrors.NewWithTrace(nil_error.New("dataset"))
	}

	csvReader := csv.NewReader(reader)
	csvReader.FieldsPerRecord = len(namnmaskinenHeader)
	csvReader.ReuseRecord = true

	header, err := csvReader.Read()
	if err != nil {
		return altshiftErrors.NewWithTrace(fmt.Errorf("csv read header: %w", err))
	}
	if !slices.Equal(header, namnmaskinenHeader) {
		return altshiftErrors.NewWithTrace(fmt.Errorf("%w: an unexpected header: %q", altshiftErrors.ErrParseError, header), header)
	}

	for {
		record, err := csvReader.Read()
		if errors.Is(err, io.EOF) {
			return nil
		}
		if err != nil {
			return altshiftErrors.NewWithTrace(fmt.Errorf("csv read: %w", err))
		}

		name, sexCode, cohortStartString, countString := record[0], record[1], record[3], record[5]
		sex, ok := namnmaskinenSexes[sexCode]
		if !ok {
			return altshiftErrors.NewWithTrace(fmt.Errorf("%w: an unknown sex: %q", altshiftErrors.ErrValidationError, sexCode), name)
		}
		cohortStart, err := strconv.Atoi(cohortStartString)
		if err != nil {
			return altshiftErrors.NewWithTrace(fmt.Errorf("strconv atoi cohort start: %w", err), name, cohortStartString)
		}
		count, err := strconv.Atoi(countString)
		if err != nil {
			return altshiftErrors.NewWithTrace(fmt.Errorf("strconv atoi count: %w", err), name, countString)
		}

		if err := dataset.AddBearers(name, sex, cohortStart, count); err != nil {
			return altshiftErrors.New(fmt.Errorf("add bearers: %w", err), name, cohortStart)
		}
	}
}

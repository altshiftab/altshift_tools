package names

import (
	"encoding/json"
	"fmt"
	"io"
	"slices"
	"strconv"

	altshiftErrors "github.com/altshiftab/utils_go/pkg/errors"
	"github.com/altshiftab/utils_go/pkg/errors/types/empty_error"
	"github.com/altshiftab/utils_go/pkg/errors/types/nil_error"
)

// SCB's table of newborns by the name they are called by, sex and the year they were named
// (Statistikdatabasen BE0001Nyfodda, 1998-2022, CC0). SCB leaves out a name, sex and year with
// fewer than 10 newborns up to 2003 and fewer than 2 from 2004, writing "..".
const ScbNewbornsUrl = "https://api.scb.se/OV0104/v1/doris/sv/ssd/BE/BE0001/BE0001D/BE0001Nyfodda"

const (
	scbNameCode = "Tilltalsnamn"
	scbSexCode  = "Kon"
	scbYearCode = "Tid"
)

// scbSexes reads the table's sexes by the text SCB gives them, rather than trusting codes 1 and 2.
var scbSexes = map[string]Sex{"flickor": Female, "pojkar": Male}

type scbVariable struct {
	Code       string   `json:"code"`
	Values     []string `json:"values"`
	ValueTexts []string `json:"valueTexts"`
}

// ScbTable is what the table's metadata says: its names, years, and the code of each sex.
type ScbTable struct {
	Names    []string
	Years    []int
	SexCodes map[string]Sex
}

// ReadScbTable reads the metadata SCB's API answers a GET of the table with.
func ReadScbTable(reader io.Reader) (*ScbTable, error) {
	if reader == nil {
		return nil, altshiftErrors.NewWithTrace(nil_error.New("reader"))
	}

	var metadata struct {
		Variables []*scbVariable `json:"variables"`
	}
	if err := json.NewDecoder(reader).Decode(&metadata); err != nil {
		return nil, altshiftErrors.NewWithTrace(fmt.Errorf("json decode: %w", err))
	}

	table := &ScbTable{SexCodes: make(map[string]Sex)}
	for _, variable := range metadata.Variables {
		if variable == nil {
			continue
		}
		switch variable.Code {
		case scbNameCode:
			table.Names = variable.Values
		case scbYearCode:
			for _, value := range variable.Values {
				year, err := strconv.Atoi(value)
				if err != nil {
					return nil, altshiftErrors.NewWithTrace(fmt.Errorf("strconv atoi year: %w", err), value)
				}
				table.Years = append(table.Years, year)
			}
		case scbSexCode:
			if len(variable.Values) != len(variable.ValueTexts) {
				return nil, altshiftErrors.NewWithTrace(fmt.Errorf("%w: %d sexes with %d texts", altshiftErrors.ErrParseError, len(variable.Values), len(variable.ValueTexts)))
			}
			for index, value := range variable.Values {
				sex, ok := scbSexes[variable.ValueTexts[index]]
				if !ok {
					return nil, altshiftErrors.NewWithTrace(fmt.Errorf("%w: an unknown sex: %q", altshiftErrors.ErrValidationError, variable.ValueTexts[index]))
				}
				table.SexCodes[value] = sex
			}
		}
	}

	if len(table.Names) == 0 {
		return nil, altshiftErrors.NewWithTrace(empty_error.New("names"))
	}
	if len(table.Years) == 0 {
		return nil, altshiftErrors.NewWithTrace(empty_error.New("years"))
	}
	if len(table.SexCodes) != 2 {
		return nil, altshiftErrors.NewWithTrace(fmt.Errorf("%w: %d sexes, want 2", altshiftErrors.ErrValidationError, len(table.SexCodes)))
	}
	slices.Sort(table.Years)

	return table, nil
}

// FirstYear and LastYear are the table's first and last years.
func (table *ScbTable) FirstYear() int { return table.Years[0] }
func (table *ScbTable) LastYear() int  { return table.Years[len(table.Years)-1] }

type scbSelection struct {
	Filter string   `json:"filter"`
	Values []string `json:"values"`
}

type scbQueryVariable struct {
	Code      string        `json:"code"`
	Selection *scbSelection `json:"selection"`
}

type scbResponseFormat struct {
	Format string `json:"format"`
}

type scbQuery struct {
	Query    []*scbQueryVariable `json:"query"`
	Response *scbResponseFormat  `json:"response"`
}

// ScbQuery is the body of a POST for the newborns given names, of both sexes and in every year. SCB
// answers at most 100,000 values a query, but its gateway gives up on a large one well before that,
// so a caller asks for a few hundred names at a time.
func ScbQuery(names []string) ([]byte, error) {
	if len(names) == 0 {
		return nil, altshiftErrors.NewWithTrace(empty_error.New("names"))
	}

	query := &scbQuery{
		Query: []*scbQueryVariable{
			{Code: scbNameCode, Selection: &scbSelection{Filter: "item", Values: names}},
			{Code: scbSexCode, Selection: &scbSelection{Filter: "all", Values: []string{"*"}}},
			{Code: scbYearCode, Selection: &scbSelection{Filter: "all", Values: []string{"*"}}},
		},
		Response: &scbResponseFormat{Format: "json"},
	}

	body, err := json.Marshal(query)
	if err != nil {
		return nil, altshiftErrors.NewWithTrace(fmt.Errorf("json marshal: %w", err))
	}
	return body, nil
}

// ReadScbNewborns adds the newborns in an answer to ScbQuery to dataset. A value SCB leaves out, and
// a zero, add nothing.
func ReadScbNewborns(reader io.Reader, table *ScbTable, dataset *Dataset) error {
	if reader == nil {
		return altshiftErrors.NewWithTrace(nil_error.New("reader"))
	}
	if table == nil {
		return altshiftErrors.NewWithTrace(nil_error.New("table"))
	}
	if dataset == nil {
		return altshiftErrors.NewWithTrace(nil_error.New("dataset"))
	}

	var answer struct {
		Columns []*struct {
			Code string `json:"code"`
			Type string `json:"type"`
		} `json:"columns"`
		Data []*struct {
			Key    []string `json:"key"`
			Values []string `json:"values"`
		} `json:"data"`
	}
	if err := json.NewDecoder(reader).Decode(&answer); err != nil {
		return altshiftErrors.NewWithTrace(fmt.Errorf("json decode: %w", err))
	}

	// The key holds the columns that are not contents, in their order; the values the contents.
	nameIndex, sexIndex, yearIndex, keyLength, valueCount := -1, -1, -1, 0, 0
	for _, column := range answer.Columns {
		if column == nil {
			return altshiftErrors.NewWithTrace(nil_error.New("column"))
		}
		if column.Type == "c" {
			valueCount++
			continue
		}
		switch column.Code {
		case scbNameCode:
			nameIndex = keyLength
		case scbSexCode:
			sexIndex = keyLength
		case scbYearCode:
			yearIndex = keyLength
		}
		keyLength++
	}
	if nameIndex < 0 || sexIndex < 0 || yearIndex < 0 || valueCount != 1 {
		return altshiftErrors.NewWithTrace(fmt.Errorf("%w: unexpected columns: name %d, sex %d, year %d, %d values", altshiftErrors.ErrParseError, nameIndex, sexIndex, yearIndex, valueCount))
	}

	for _, datum := range answer.Data {
		if datum == nil || len(datum.Key) != keyLength || len(datum.Values) != 1 {
			return altshiftErrors.NewWithTrace(fmt.Errorf("%w: an unexpected row: %v", altshiftErrors.ErrParseError, datum))
		}

		value := datum.Values[0]
		if value == ".." {
			continue
		}
		count, err := strconv.Atoi(value)
		if err != nil {
			return altshiftErrors.NewWithTrace(fmt.Errorf("strconv atoi count: %w", err), datum.Key, value)
		}
		if count == 0 {
			continue
		}

		sex, ok := table.SexCodes[datum.Key[sexIndex]]
		if !ok {
			return altshiftErrors.NewWithTrace(fmt.Errorf("%w: an unknown sex: %q", altshiftErrors.ErrValidationError, datum.Key[sexIndex]), datum.Key)
		}
		year, err := strconv.Atoi(datum.Key[yearIndex])
		if err != nil {
			return altshiftErrors.NewWithTrace(fmt.Errorf("strconv atoi year: %w", err), datum.Key)
		}

		if err := dataset.AddNewborns(datum.Key[nameIndex], sex, year, count); err != nil {
			return altshiftErrors.New(fmt.Errorf("add newborns: %w", err), datum.Key)
		}
	}

	return nil
}

package names

import (
	"bufio"
	"encoding/csv"
	"errors"
	"fmt"
	"io"
	"slices"
	"strconv"
	"time"
	"unicode/utf8"

	altshiftErrors "github.com/altshiftab/utils_go/pkg/errors"
	"github.com/altshiftab/utils_go/pkg/errors/types/nil_error"
)

// Skatteverket's newborns by the name they are called by, sex and year of birth (Statistikportalen,
// "Namn på nyfödda", from 2021, published through Sveriges dataportal), as one CSV. A name is given
// for a sex and year when at least 5 were given it. The file is ISO 8859-1.
const SkatteverketNewbornsUrl = "https://skatteverket.entryscape.net/store/26/resource/417"

const skatteverketTotalGrouping = "Total"

var skatteverketHeader = []string{
	"GRUPPERING", "UPPDATERINGSDATUM", "FODELSEAR", "NAMN", "KÖN", "RANGORDNING", "GRUPPERINGSVÄRDE", "ANTAL",
}

var skatteverketSexes = map[string]Sex{"Kvinna": Female, "Man": Male}

// SkatteverketNewborns is the newborns of one name, sex and year in the whole country.
type SkatteverketNewborns struct {
	Name  string
	Sex   Sex
	Year  int
	Count int
	// Updated is the day the year's figures were last updated.
	Updated time.Time
}

// latin1Reader reads ISO 8859-1 as UTF-8. A byte the C1 controls would take is refused rather than
// guessed at: it would mean the file is in Windows-1252, or broken.
type latin1Reader struct {
	reader  *bufio.Reader
	pending []byte
}

func (latin1 *latin1Reader) Read(buffer []byte) (int, error) {
	written := 0
	for written < len(buffer) {
		if len(latin1.pending) > 0 {
			copied := copy(buffer[written:], latin1.pending)
			latin1.pending = latin1.pending[copied:]
			written += copied
			continue
		}

		character, err := latin1.reader.ReadByte()
		if err != nil {
			if written > 0 && errors.Is(err, io.EOF) {
				return written, nil
			}
			return written, err
		}
		if character >= 0x80 && character < 0xa0 {
			return written, altshiftErrors.NewWithTrace(fmt.Errorf("%w: a C1 control byte: %#x", altshiftErrors.ErrParseError, character))
		}
		latin1.pending = utf8.AppendRune(latin1.pending[:0], rune(character))
	}
	return written, nil
}

// ReadSkatteverket reads the country's figures out of the CSV read from reader; the counties' and
// municipalities' are left. A file with none for the country is refused: the grouping would have
// been renamed, and the years only Skatteverket has would go missing without a word.
func ReadSkatteverket(reader io.Reader) ([]*SkatteverketNewborns, error) {
	if reader == nil {
		return nil, altshiftErrors.NewWithTrace(nil_error.New("reader"))
	}

	csvReader := csv.NewReader(&latin1Reader{reader: bufio.NewReader(reader)})
	csvReader.FieldsPerRecord = len(skatteverketHeader)

	header, err := csvReader.Read()
	if err != nil {
		return nil, altshiftErrors.NewWithTrace(fmt.Errorf("csv read header: %w", err))
	}
	if !slices.Equal(header, skatteverketHeader) {
		return nil, altshiftErrors.NewWithTrace(fmt.Errorf("%w: an unexpected header: %q", altshiftErrors.ErrParseError, header), header)
	}

	var newborns []*SkatteverketNewborns
	for {
		record, err := csvReader.Read()
		if errors.Is(err, io.EOF) {
			if len(newborns) == 0 {
				return nil, altshiftErrors.NewWithTrace(
					fmt.Errorf("%w: no rows grouped %q", altshiftErrors.ErrValidationError, skatteverketTotalGrouping),
				)
			}
			return newborns, nil
		}
		if err != nil {
			return nil, altshiftErrors.NewWithTrace(fmt.Errorf("csv read: %w", err))
		}
		if record[0] != skatteverketTotalGrouping {
			continue
		}

		name := record[3]
		sex, ok := skatteverketSexes[record[4]]
		if !ok {
			return nil, altshiftErrors.NewWithTrace(fmt.Errorf("%w: an unknown sex: %q", altshiftErrors.ErrValidationError, record[4]), name)
		}
		year, err := strconv.Atoi(record[2])
		if err != nil {
			return nil, altshiftErrors.NewWithTrace(fmt.Errorf("strconv atoi year: %w", err), name, record[2])
		}
		count, err := strconv.Atoi(record[7])
		if err != nil {
			return nil, altshiftErrors.NewWithTrace(fmt.Errorf("strconv atoi count: %w", err), name, record[7])
		}

		updated, err := time.Parse(time.DateOnly, record[1])
		if err != nil {
			return nil, altshiftErrors.NewWithTrace(fmt.Errorf("time parse updated: %w", err), name, record[1])
		}

		newborns = append(newborns, &SkatteverketNewborns{Name: name, Sex: sex, Year: year, Count: count, Updated: updated})
	}
}

// CompleteYears are the years in newborns after afterYear that were updated after they ended: the
// year being born in is published as it goes.
func CompleteYears(newborns []*SkatteverketNewborns, afterYear int) []int {
	complete := make(map[int]bool)
	for _, entry := range newborns {
		if entry == nil || entry.Year <= afterYear {
			continue
		}
		updatedAfterTheYear := entry.Updated.Year() > entry.Year
		if previous, seen := complete[entry.Year]; seen {
			complete[entry.Year] = previous && updatedAfterTheYear
		} else {
			complete[entry.Year] = updatedAfterTheYear
		}
	}

	var years []int
	for year, isComplete := range complete {
		if isComplete {
			years = append(years, year)
		}
	}
	slices.Sort(years)
	return years
}

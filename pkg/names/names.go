// Package names builds the name statistics the /namn page searches in the browser: the first names
// of everyone registered in Sweden on 31 December 1997, by sex and five-year birth cohort, as the
// CD-ROM Namnmaskinen gives them, and the names newborns were given since, by sex and year, from SCB
// up to its last year and from Skatteverket after it.
package names

import (
	"bufio"
	"fmt"
	"io"
	"slices"
	"strconv"
	"strings"
	"unicode"

	altshiftErrors "github.com/altshiftab/utils_go/pkg/errors"
	"github.com/altshiftab/utils_go/pkg/errors/types/empty_error"
	"github.com/altshiftab/utils_go/pkg/errors/types/nil_error"
)

// The register Namnmaskinen counts: born 1885 or later, in five-year cohorts, the last of which ends
// with the register, on 31 December 1997.
const (
	FirstCohort         = 1885
	CohortWidth         = 5
	CohortCount         = 23
	LastCohortBirthYear = 1997
)

// FormatVersion is the first line of what Write writes; the page refuses any other.
const FormatVersion = "#names 1"

type Sex int

const (
	Female Sex = iota
	Male
)

// Name is one name's figures. Bearers are counted in every first name a person has; newborns only
// in the name they are called by.
type Name struct {
	// Display is how the name is written: a newborn source's spelling where there is one, otherwise
	// the register's capitals as TitleCase writes them.
	Display  string
	Bearers  [2][CohortCount]int
	Newborns [2][]int
}

// Dataset holds every name, keyed by its capitals.
type Dataset struct {
	FirstNewbornYear int
	LastNewbornYear  int
	// LastScbYear is SCB's last year; the years after it are Skatteverket's.
	LastScbYear int

	names map[string]*Name
}

func NewDataset(firstNewbornYear, lastScbYear, lastNewbornYear int) (*Dataset, error) {
	if firstNewbornYear > lastScbYear || lastScbYear > lastNewbornYear {
		return nil, altshiftErrors.NewWithTrace(
			fmt.Errorf("%w: newborn years out of order: %d, %d, %d", altshiftErrors.ErrValidationError, firstNewbornYear, lastScbYear, lastNewbornYear),
		)
	}

	return &Dataset{
		FirstNewbornYear: firstNewbornYear,
		LastNewbornYear:  lastNewbornYear,
		LastScbYear:      lastScbYear,
		names:            make(map[string]*Name),
	}, nil
}

func Key(name string) string {
	return strings.ToUpper(name)
}

// TitleCase writes a name the register has in capitals as a name is written: "ANN-MARIE" as
// "Ann-Marie".
func TitleCase(name string) string {
	var builder strings.Builder
	start := true
	for _, character := range name {
		if start {
			builder.WriteRune(unicode.ToUpper(character))
		} else {
			builder.WriteRune(unicode.ToLower(character))
		}
		start = character == '-' || character == ' '
	}
	return builder.String()
}

// displaySpelling is how a newborn source's spelling is shown: as given, unless it is in capitals or
// has a capital inside a word, as a few in SCB's table do ("SEVERIN", "AnaBelle", "MajaStina"), which
// TitleCase writes as a name is written. A capital after an apostrophe ("D´Angelo") stays.
func displaySpelling(name string) string {
	letters, lower := 0, 0
	previousLower := false
	for _, character := range name {
		if unicode.IsLetter(character) {
			letters++
		}
		if unicode.IsLower(character) {
			lower++
		}
		if previousLower && unicode.IsUpper(character) {
			return TitleCase(name)
		}
		previousLower = unicode.IsLower(character)
	}
	if letters > 1 && lower == 0 {
		return TitleCase(name)
	}
	return name
}

func checkName(name string) error {
	if strings.TrimSpace(name) == "" {
		return altshiftErrors.NewWithTrace(empty_error.New("name"))
	}
	if strings.ContainsAny(name, "\t\n\r") {
		return altshiftErrors.NewWithTrace(fmt.Errorf("%w: a name with a tab or a line break: %q", altshiftErrors.ErrValidationError, name), name)
	}
	return nil
}

func (dataset *Dataset) entry(name string) *Name {
	key := Key(name)
	entry := dataset.names[key]
	if entry == nil {
		entry = &Name{}
		for sex := range entry.Newborns {
			entry.Newborns[sex] = make([]int, dataset.LastNewbornYear-dataset.FirstNewbornYear+1)
		}
		dataset.names[key] = entry
	}
	return entry
}

// AddBearers adds count bearers of name of sex in the cohort that starts in cohortStart.
func (dataset *Dataset) AddBearers(name string, sex Sex, cohortStart int, count int) error {
	if err := checkName(name); err != nil {
		return err
	}
	if sex != Female && sex != Male {
		return altshiftErrors.NewWithTrace(fmt.Errorf("%w: an unknown sex: %d", altshiftErrors.ErrValidationError, sex), name)
	}
	offset := cohortStart - FirstCohort
	if offset < 0 || offset%CohortWidth != 0 || offset/CohortWidth >= CohortCount {
		return altshiftErrors.NewWithTrace(fmt.Errorf("%w: not a cohort: %d", altshiftErrors.ErrValidationError, cohortStart), name)
	}
	if count < 0 {
		return altshiftErrors.NewWithTrace(fmt.Errorf("%w: a negative count: %d", altshiftErrors.ErrValidationError, count), name)
	}

	entry := dataset.entry(name)
	entry.Bearers[sex][offset/CohortWidth] += count
	if entry.Display == "" {
		entry.Display = TitleCase(name)
	}
	return nil
}

// AddNewborns sets the newborns of sex given name in year. The spelling a newborn source gives, as
// displaySpelling writes it, replaces the register's capitals, the last one added winning.
func (dataset *Dataset) AddNewborns(name string, sex Sex, year int, count int) error {
	if err := checkName(name); err != nil {
		return err
	}
	if sex != Female && sex != Male {
		return altshiftErrors.NewWithTrace(fmt.Errorf("%w: an unknown sex: %d", altshiftErrors.ErrValidationError, sex), name)
	}
	if year < dataset.FirstNewbornYear || year > dataset.LastNewbornYear {
		return altshiftErrors.NewWithTrace(fmt.Errorf("%w: a year out of range: %d", altshiftErrors.ErrValidationError, year), name)
	}
	if count < 0 {
		return altshiftErrors.NewWithTrace(fmt.Errorf("%w: a negative count: %d", altshiftErrors.ErrValidationError, count), name)
	}

	entry := dataset.entry(name)
	entry.Newborns[sex][year-dataset.FirstNewbornYear] = count
	entry.Display = displaySpelling(name)
	return nil
}

// Get returns the figures of name, or nil.
func (dataset *Dataset) Get(name string) *Name {
	return dataset.names[Key(name)]
}

func (dataset *Dataset) Len() int {
	return len(dataset.names)
}

// weight is what the page orders its suggestions by: everyone counted with the name.
func (name *Name) weight() int {
	total := 0
	for sex := range name.Bearers {
		for _, count := range name.Bearers[sex] {
			total += count
		}
		for _, count := range name.Newborns[sex] {
			total += count
		}
	}
	return total
}

// encodeCounts writes counts separated by commas, a zero as nothing and without the zeros at the end:
// most names have bearers in a few cohorts only.
func encodeCounts(counts []int) string {
	end := len(counts)
	for end > 0 && counts[end-1] == 0 {
		end--
	}

	var builder strings.Builder
	for index, count := range counts[:end] {
		if index > 0 {
			builder.WriteByte(',')
		}
		if count != 0 {
			builder.WriteString(strconv.Itoa(count))
		}
	}
	return builder.String()
}

// Write writes the dataset as the page reads it: a version line, the cohorts (first, width, count, the
// last birth year in the last), the newborn years (first, last, SCB's last), then a line per name,
// in the order of its capitals:
//
//	Name	weight	women 1997	men 1997	girls born	boys born
//
// each list of counts as encodeCounts writes it.
func (dataset *Dataset) Write(writer io.Writer) error {
	if writer == nil {
		return altshiftErrors.NewWithTrace(nil_error.New("writer"))
	}

	keys := make([]string, 0, len(dataset.names))
	for key := range dataset.names {
		keys = append(keys, key)
	}
	slices.Sort(keys)

	buffered := bufio.NewWriter(writer)
	if _, err := fmt.Fprintf(
		buffered,
		"%s\ncohorts\t%d\t%d\t%d\t%d\nnewborns\t%d\t%d\t%d\n",
		FormatVersion,
		FirstCohort, CohortWidth, CohortCount, LastCohortBirthYear,
		dataset.FirstNewbornYear, dataset.LastNewbornYear, dataset.LastScbYear,
	); err != nil {
		return altshiftErrors.NewWithTrace(fmt.Errorf("fprintf header: %w", err))
	}

	for _, key := range keys {
		entry := dataset.names[key]
		if entry == nil {
			continue
		}
		if _, err := fmt.Fprintf(
			buffered,
			"%s\t%d\t%s\t%s\t%s\t%s\n",
			entry.Display,
			entry.weight(),
			encodeCounts(entry.Bearers[Female][:]),
			encodeCounts(entry.Bearers[Male][:]),
			encodeCounts(entry.Newborns[Female]),
			encodeCounts(entry.Newborns[Male]),
		); err != nil {
			return altshiftErrors.NewWithTrace(fmt.Errorf("fprintf name: %w", err), key)
		}
	}

	if err := buffered.Flush(); err != nil {
		return altshiftErrors.NewWithTrace(fmt.Errorf("flush: %w", err))
	}
	return nil
}

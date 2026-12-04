package names

import (
	"bytes"
	"encoding/json"
	"slices"
	"strings"
	"testing"
	"time"
)

func newTestDataset(t *testing.T) *Dataset {
	t.Helper()
	dataset, err := NewDataset(1998, 2022, 2025)
	if err != nil {
		t.Fatalf("new dataset: %v", err)
	}
	return dataset
}

func TestTitleCase(t *testing.T) {
	t.Parallel()

	testCases := []struct {
		name     string
		input    string
		expected string
	}{
		{name: "a plain name", input: "ANNA", expected: "Anna"},
		{name: "a double name", input: "ANN-MARIE", expected: "Ann-Marie"},
		{name: "two words", input: "MARIA JOSÉ", expected: "Maria José"},
		{name: "Swedish letters", input: "ÅSA", expected: "Åsa"},
		{name: "an apostrophe is left as it is", input: "D'ANGELO", expected: "D'angelo"},
	}
	for _, testCase := range testCases {
		t.Run(testCase.name, func(t *testing.T) {
			t.Parallel()
			if got := TitleCase(testCase.input); got != testCase.expected {
				t.Errorf("TitleCase(%q) = %q, want %q", testCase.input, got, testCase.expected)
			}
		})
	}
}

func TestEncodeCounts(t *testing.T) {
	t.Parallel()

	testCases := []struct {
		name     string
		counts   []int
		expected string
	}{
		{name: "nothing", counts: []int{0, 0, 0}, expected: ""},
		{name: "zeros are left empty", counts: []int{0, 3, 0, 12}, expected: ",3,,12"},
		{name: "trailing zeros are dropped", counts: []int{5, 0, 7, 0, 0}, expected: "5,,7"},
		{name: "all counted", counts: []int{1, 2}, expected: "1,2"},
	}
	for _, testCase := range testCases {
		t.Run(testCase.name, func(t *testing.T) {
			t.Parallel()
			if got := encodeCounts(testCase.counts); got != testCase.expected {
				t.Errorf("encodeCounts(%v) = %q, want %q", testCase.counts, got, testCase.expected)
			}
		})
	}
}

func TestNewDatasetOrder(t *testing.T) {
	t.Parallel()
	if _, err := NewDataset(2000, 1999, 2025); err == nil {
		t.Error("newborn years out of order were accepted")
	}
	if _, err := NewDataset(1998, 2022, 2021); err == nil {
		t.Error("a last year before SCB's was accepted")
	}
}

func TestAddErrors(t *testing.T) {
	t.Parallel()

	testCases := []struct {
		name string
		add  func(dataset *Dataset) error
	}{
		{name: "an empty name", add: func(dataset *Dataset) error { return dataset.AddBearers(" ", Female, 1900, 1) }},
		{name: "a tab in a name", add: func(dataset *Dataset) error { return dataset.AddBearers("AN\tNA", Female, 1900, 1) }},
		{name: "a line break in a name", add: func(dataset *Dataset) error { return dataset.AddNewborns("An\nna", Female, 2000, 1) }},
		{name: "a year between cohorts", add: func(dataset *Dataset) error { return dataset.AddBearers("ANNA", Female, 1902, 1) }},
		{name: "a cohort before the first", add: func(dataset *Dataset) error { return dataset.AddBearers("ANNA", Female, 1880, 1) }},
		{name: "a cohort after the last", add: func(dataset *Dataset) error { return dataset.AddBearers("ANNA", Female, 2000, 1) }},
		{name: "a negative count", add: func(dataset *Dataset) error { return dataset.AddBearers("ANNA", Female, 1900, -1) }},
		{name: "an unknown sex", add: func(dataset *Dataset) error { return dataset.AddBearers("ANNA", Sex(2), 1900, 1) }},
		{name: "a newborn year before the first", add: func(dataset *Dataset) error { return dataset.AddNewborns("Anna", Female, 1997, 1) }},
		{name: "a newborn year after the last", add: func(dataset *Dataset) error { return dataset.AddNewborns("Anna", Female, 2026, 1) }},
	}
	for _, testCase := range testCases {
		t.Run(testCase.name, func(t *testing.T) {
			t.Parallel()
			if err := testCase.add(newTestDataset(t)); err == nil {
				t.Error("accepted")
			}
		})
	}
}

func TestDisplay(t *testing.T) {
	t.Parallel()

	testCases := []struct {
		name     string
		add      func(dataset *Dataset) error
		expected string
	}{
		{
			name:     "the register's capitals alone",
			add:      func(dataset *Dataset) error { return dataset.AddBearers("ANN-MARIE", Female, 1950, 3) },
			expected: "Ann-Marie",
		},
		{
			name: "a newborn spelling replaces the capitals",
			add: func(dataset *Dataset) error {
				if err := dataset.AddBearers("D´ANGELO", Male, 1950, 3); err != nil {
					return err
				}
				return dataset.AddNewborns("D´Angelo", Male, 2000, 2)
			},
			expected: "D´Angelo",
		},
		{
			name: "the capitals do not replace a newborn spelling",
			add: func(dataset *Dataset) error {
				if err := dataset.AddNewborns("D´Angelo", Male, 2000, 2); err != nil {
					return err
				}
				return dataset.AddBearers("D´ANGELO", Male, 1990, 1)
			},
			expected: "D´Angelo",
		},
		{
			name:     "a newborn spelling in capitals is written as a name",
			add:      func(dataset *Dataset) error { return dataset.AddNewborns("SEVERIN", Male, 2004, 3) },
			expected: "Severin",
		},
		{
			name:     "a capital inside a word is written as a name",
			add:      func(dataset *Dataset) error { return dataset.AddNewborns("AnaBelle", Female, 2010, 2) },
			expected: "Anabelle",
		},
		{
			name:     "a capital after an apostrophe stays",
			add:      func(dataset *Dataset) error { return dataset.AddNewborns("D´Angelo", Male, 2010, 2) },
			expected: "D´Angelo",
		},
		{
			name:     "a one-letter name stays",
			add:      func(dataset *Dataset) error { return dataset.AddNewborns("A", Female, 2010, 2) },
			expected: "A",
		},
		{
			name: "the last newborn source wins",
			add: func(dataset *Dataset) error {
				if err := dataset.AddNewborns("ELLIE", Female, 2010, 2); err != nil {
					return err
				}
				return dataset.AddNewborns("Ellie", Female, 2024, 9)
			},
			expected: "Ellie",
		},
	}
	for _, testCase := range testCases {
		t.Run(testCase.name, func(t *testing.T) {
			t.Parallel()
			dataset := newTestDataset(t)
			if err := testCase.add(dataset); err != nil {
				t.Fatalf("add: %v", err)
			}
			if dataset.Len() != 1 {
				t.Fatalf("%d names, want 1", dataset.Len())
			}
			for _, entry := range dataset.names {
				if entry.Display != testCase.expected {
					t.Errorf("display %q, want %q", entry.Display, testCase.expected)
				}
			}
		})
	}
}

func TestWrite(t *testing.T) {
	t.Parallel()

	dataset := newTestDataset(t)
	for _, add := range []func() error{
		func() error { return dataset.AddBearers("ÅSA", Female, 1960, 12) },
		func() error { return dataset.AddBearers("ÅSA", Female, 1965, 3) },
		func() error { return dataset.AddBearers("ÅSA", Male, 1960, 1) },
		func() error { return dataset.AddBearers("ANNA", Female, 1885, 2) },
		func() error { return dataset.AddBearers("ANNA", Female, 1885, 1) },
		func() error { return dataset.AddNewborns("Anna", Female, 1998, 536) },
		func() error { return dataset.AddNewborns("Anna", Female, 2025, 63) },
		func() error { return dataset.AddNewborns("Liam", Male, 2000, 147) },
	} {
		if err := add(); err != nil {
			t.Fatalf("add: %v", err)
		}
	}

	var buffer bytes.Buffer
	if err := dataset.Write(&buffer); err != nil {
		t.Fatalf("write: %v", err)
	}

	expected := strings.Join([]string{
		"#names 1",
		"cohorts\t1885\t5\t23\t1997",
		"newborns\t1998\t2025\t2022",
		"Anna\t602\t3\t\t536" + strings.Repeat(",", 27) + "63\t",
		"Liam\t147\t\t\t\t,,147",
		"Åsa\t16\t,,,,,,,,,,,,,,,12,3\t,,,,,,,,,,,,,,,1\t\t",
		"",
	}, "\n")
	if got := buffer.String(); got != expected {
		t.Errorf("wrote\n%q\nwant\n%q", got, expected)
	}
}

func TestReadNamnmaskinen(t *testing.T) {
	t.Parallel()

	testCases := []struct {
		name    string
		csv     string
		check   func(t *testing.T, dataset *Dataset)
		refused bool
	}{
		{
			name: "bearers by sex and cohort",
			csv: "name,gender,total,cohort_start,cohort_end,count\n" +
				"FLORA,K,262,1895,1899,1\n" +
				"FLORA,K,262,1900,1904,5\n" +
				"FLORA,M,1,1940,1944,1\n",
			check: func(t *testing.T, dataset *Dataset) {
				flora := dataset.Get("Flora")
				if flora == nil {
					t.Fatal("no Flora")
				}
				if flora.Bearers[Female][2] != 1 || flora.Bearers[Female][3] != 5 || flora.Bearers[Male][11] != 1 {
					t.Errorf("bearers %v", flora.Bearers)
				}
				if flora.Display != "Flora" {
					t.Errorf("display %q", flora.Display)
				}
			},
		},
		{name: "another header", csv: "namn,kön,antal\nANNA,K,1\n", refused: true},
		{name: "an unknown sex", csv: "name,gender,total,cohort_start,cohort_end,count\nANNA,X,1,1900,1904,1\n", refused: true},
		{name: "a count that is no number", csv: "name,gender,total,cohort_start,cohort_end,count\nANNA,K,1,1900,1904,many\n", refused: true},
		{name: "a cohort out of range", csv: "name,gender,total,cohort_start,cohort_end,count\nANNA,K,1,2000,2004,1\n", refused: true},
		{name: "a short row", csv: "name,gender,total,cohort_start,cohort_end,count\nANNA,K,1\n", refused: true},
	}
	for _, testCase := range testCases {
		t.Run(testCase.name, func(t *testing.T) {
			t.Parallel()
			dataset := newTestDataset(t)
			err := ReadNamnmaskinen(strings.NewReader(testCase.csv), dataset)
			if testCase.refused {
				if err == nil {
					t.Error("accepted")
				}
				return
			}
			if err != nil {
				t.Fatalf("read: %v", err)
			}
			testCase.check(t, dataset)
		})
	}
}

const scbTableJson = `{"title":"Antal nyfödda","variables":[
	{"code":"Tilltalsnamn","text":"tilltalsnamn","values":["Aabid","Anna"],"valueTexts":["Aabid","Anna"]},
	{"code":"Kon","text":"kön","values":["2","1"],"valueTexts":["flickor","pojkar"]},
	{"code":"ContentsCode","text":"tabellinnehåll","values":["000004F5"],"valueTexts":["Antal"]},
	{"code":"Tid","text":"år","values":["1999","1998","2022"],"valueTexts":["1999","1998","2022"],"time":true}]}`

func TestReadScbTable(t *testing.T) {
	t.Parallel()

	table, err := ReadScbTable(strings.NewReader(scbTableJson))
	if err != nil {
		t.Fatalf("read: %v", err)
	}
	if !slices.Equal(table.Names, []string{"Aabid", "Anna"}) {
		t.Errorf("names %v", table.Names)
	}
	if table.FirstYear() != 1998 || table.LastYear() != 2022 {
		t.Errorf("years %v", table.Years)
	}
	if table.SexCodes["2"] != Female || table.SexCodes["1"] != Male {
		t.Errorf("sexes %v", table.SexCodes)
	}

	for _, refused := range []struct{ name, json string }{
		{name: "no names", json: `{"variables":[{"code":"Kon","values":["2","1"],"valueTexts":["flickor","pojkar"]},{"code":"Tid","values":["1998"],"valueTexts":["1998"]}]}`},
		{name: "an unknown sex", json: `{"variables":[{"code":"Tilltalsnamn","values":["Anna"],"valueTexts":["Anna"]},{"code":"Kon","values":["2","1"],"valueTexts":["kvinnor","pojkar"]},{"code":"Tid","values":["1998"],"valueTexts":["1998"]}]}`},
		{name: "a year that is no number", json: `{"variables":[{"code":"Tilltalsnamn","values":["Anna"],"valueTexts":["Anna"]},{"code":"Kon","values":["2","1"],"valueTexts":["flickor","pojkar"]},{"code":"Tid","values":["1998M01"],"valueTexts":["1998M01"]}]}`},
		{name: "not JSON", json: `<html>`},
	} {
		t.Run(refused.name, func(t *testing.T) {
			t.Parallel()
			if _, err := ReadScbTable(strings.NewReader(refused.json)); err == nil {
				t.Error("accepted")
			}
		})
	}
}

func TestScbQuery(t *testing.T) {
	t.Parallel()

	body, err := ScbQuery([]string{"Anna", "Liam"})
	if err != nil {
		t.Fatalf("query: %v", err)
	}
	var query scbQuery
	if err := json.Unmarshal(body, &query); err != nil {
		t.Fatalf("unmarshal: %v", err)
	}
	if len(query.Query) != 3 || query.Query[0] == nil || query.Query[0].Selection == nil ||
		query.Query[0].Code != "Tilltalsnamn" || !slices.Equal(query.Query[0].Selection.Values, []string{"Anna", "Liam"}) {
		t.Errorf("query %s", body)
	}
	if query.Response == nil || query.Response.Format != "json" {
		t.Errorf("response %s", body)
	}

	if _, err := ScbQuery(nil); err == nil {
		t.Error("an empty query was made")
	}
}

func TestReadScbNewborns(t *testing.T) {
	t.Parallel()

	table, err := ReadScbTable(strings.NewReader(scbTableJson))
	if err != nil {
		t.Fatalf("read table: %v", err)
	}

	const columns = `"columns":[{"code":"Tilltalsnamn","type":"d"},{"code":"Kon","type":"d"},{"code":"Tid","type":"t"},{"code":"000004F5","type":"c"}]`
	testCases := []struct {
		name    string
		json    string
		check   func(t *testing.T, dataset *Dataset)
		refused bool
	}{
		{
			name: "counts, with what SCB leaves out and zeros adding nothing",
			json: `{` + columns + `,"data":[
				{"key":["Anna","2","1998"],"values":["536"]},
				{"key":["Anna","1","1998"],"values":[".."]},
				{"key":["Aabid","1","2022"],"values":["2"]},
				{"key":["Aabid","2","2022"],"values":["0"]}]}`,
			check: func(t *testing.T, dataset *Dataset) {
				anna := dataset.Get("ANNA")
				if anna == nil || anna.Newborns[Female][0] != 536 || anna.Newborns[Male][0] != 0 {
					t.Errorf("Anna %+v", anna)
				}
				aabid := dataset.Get("Aabid")
				if aabid == nil || aabid.Newborns[Male][24] != 2 || aabid.Newborns[Female][24] != 0 {
					t.Errorf("Aabid %+v", aabid)
				}
				if dataset.Len() != 2 {
					t.Errorf("%d names", dataset.Len())
				}
			},
		},
		{
			name: "the key in another order",
			json: `{"columns":[{"code":"Tid","type":"t"},{"code":"Kon","type":"d"},{"code":"Tilltalsnamn","type":"d"},{"code":"000004F5","type":"c"}],"data":[{"key":["2000","1","Liam"],"values":["147"]}]}`,
			check: func(t *testing.T, dataset *Dataset) {
				if liam := dataset.Get("Liam"); liam == nil || liam.Newborns[Male][2] != 147 {
					t.Errorf("Liam %+v", liam)
				}
			},
		},
		{name: "a count that is no number", json: `{` + columns + `,"data":[{"key":["Anna","2","1998"],"values":["many"]}]}`, refused: true},
		{name: "an unknown sex code", json: `{` + columns + `,"data":[{"key":["Anna","3","1998"],"values":["5"]}]}`, refused: true},
		{name: "a short key", json: `{` + columns + `,"data":[{"key":["Anna","2"],"values":["5"]}]}`, refused: true},
		{name: "no year column", json: `{"columns":[{"code":"Tilltalsnamn","type":"d"},{"code":"Kon","type":"d"},{"code":"000004F5","type":"c"}],"data":[]}`, refused: true},
		{name: "a year outside the dataset", json: `{` + columns + `,"data":[{"key":["Anna","2","1990"],"values":["5"]}]}`, refused: true},
	}
	for _, testCase := range testCases {
		t.Run(testCase.name, func(t *testing.T) {
			t.Parallel()
			dataset := newTestDataset(t)
			err := ReadScbNewborns(strings.NewReader(testCase.json), table, dataset)
			if testCase.refused {
				if err == nil {
					t.Error("accepted")
				}
				return
			}
			if err != nil {
				t.Fatalf("read: %v", err)
			}
			testCase.check(t, dataset)
		})
	}
}

// latin1 writes s as ISO 8859-1, as Skatteverket's file is.
func latin1(t *testing.T, s string) []byte {
	t.Helper()
	var encoded []byte
	for _, character := range s {
		if character > 0xff {
			t.Fatalf("%q is not in ISO 8859-1", character)
		}
		encoded = append(encoded, byte(character)) //nolint:gosec // At most 0xff, checked above.
	}
	return encoded
}

const skatteverketHeaderLine = `"GRUPPERING","UPPDATERINGSDATUM","FODELSEAR","NAMN","KÖN","RANGORDNING","GRUPPERINGSVÄRDE","ANTAL"` + "\n"

func TestReadSkatteverket(t *testing.T) {
	t.Parallel()

	data := latin1(t, skatteverketHeaderLine+
		`"Kommun","2026-06-14","2025","Selma","Kvinna","1","ALE","5"`+"\n"+
		`"Län","2026-06-14","2025","Selma","Kvinna","1","VÄSTRA GÖTALAND","40"`+"\n"+
		`"Total","2026-06-14","2025","Åke","Man","300","Ingen gruppering","12"`+"\n"+
		`"Total","2026-06-14","2025","Chloé","Kvinna","400","Ingen gruppering","7"`+"\n")

	newborns, err := ReadSkatteverket(bytes.NewReader(data))
	if err != nil {
		t.Fatalf("read: %v", err)
	}
	updated := time.Date(2026, time.June, 14, 0, 0, 0, 0, time.UTC)
	expected := []*SkatteverketNewborns{
		{Name: "Åke", Sex: Male, Year: 2025, Count: 12, Updated: updated},
		{Name: "Chloé", Sex: Female, Year: 2025, Count: 7, Updated: updated},
	}
	if len(newborns) != len(expected) {
		t.Fatalf("%d newborns, want %d", len(newborns), len(expected))
	}
	for index, entry := range newborns {
		if *entry != *expected[index] {
			t.Errorf("newborns[%d] = %+v, want %+v", index, *entry, *expected[index])
		}
	}

	for _, refused := range []struct {
		name string
		data []byte
	}{
		{name: "UTF-8 rather than ISO 8859-1", data: []byte(skatteverketHeaderLine)},
		{name: "a C1 control byte", data: append(latin1(t, skatteverketHeaderLine), []byte("\"Total\",\"2026-06-14\",\"2025\",\"\x8aa\",\"Kvinna\",\"1\",\"x\",\"5\"\n")...)},
		{name: "an unknown sex", data: latin1(t, skatteverketHeaderLine+`"Total","2026-06-14","2025","Alex","Annan","1","x","5"`+"\n")},
		{name: "a count that is no number", data: latin1(t, skatteverketHeaderLine+`"Total","2026-06-14","2025","Alex","Man","1","x","fem"`+"\n")},
		{name: "an update day in another format", data: latin1(t, skatteverketHeaderLine+`"Total","20260614","2025","Alex","Man","1","x","5"`+"\n")},
		{name: "an update day without leading zeros", data: latin1(t, skatteverketHeaderLine+`"Total","2026-6-14","2025","Alex","Man","1","x","5"`+"\n")},
		{name: "no rows for the whole country", data: latin1(t, skatteverketHeaderLine+`"Riket","2026-06-14","2025","Alex","Man","1","x","5"`+"\n")},
		{name: "no rows at all", data: latin1(t, skatteverketHeaderLine)},
	} {
		t.Run(refused.name, func(t *testing.T) {
			t.Parallel()
			if _, err := ReadSkatteverket(bytes.NewReader(refused.data)); err == nil {
				t.Error("accepted")
			}
		})
	}
}

func TestCompleteYears(t *testing.T) {
	t.Parallel()

	day := func(year int, month time.Month, day int) time.Time {
		return time.Date(year, month, day, 0, 0, 0, 0, time.UTC)
	}
	newborns := []*SkatteverketNewborns{
		{Year: 2021, Updated: day(2023, time.December, 16)},
		{Year: 2023, Updated: day(2024, time.June, 13)},
		{Year: 2024, Updated: day(2025, time.June, 14)},
		{Year: 2025, Updated: day(2026, time.June, 14)},
		// Published as it goes: updated before it ended, on its last day too.
		{Year: 2026, Updated: day(2026, time.June, 14)},
		{Year: 2027, Updated: day(2027, time.December, 31)},
		// One name of a year updated late makes no difference; one updated early makes it incomplete.
		{Year: 2024, Updated: day(2024, time.November, 30)},
		nil,
	}
	if got := CompleteYears(newborns, 2022); !slices.Equal(got, []int{2023, 2025}) {
		t.Errorf("complete years %v, want [2023 2025]", got)
	}
}

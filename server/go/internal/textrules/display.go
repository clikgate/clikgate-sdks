// Port of signing/src/text.ts, "THE ORDER A SCREEN SHOWS" (SPEC.md 11.2): the orders in which a screen shows a
// text with right-to-left characters, so that every rule also reads the text the way a reader's eye meets it.

package textrules

// How a screen sets one code point.
type side uint8

const (
	sideNeutral side = 0
	sideLeft    side = 1
	sideRight   side = 2
	sideDigit   side = 3
)

// digitLike reports whether the code point is read as digits and nothing else (`7`, a digit of any script, a
// circled digit).
func digitLike(codePoint rune) bool {
	if codePoint < 0x80 {
		return codePoint >= '0' && codePoint <= '9'
	}
	folded := Fold(string(codePoint))
	if folded == "" {
		return false
	}
	for _, char := range folded {
		if char < '0' || char > '9' {
			return false
		}
	}
	return true
}

// kindOf says how a screen sets one code point: from the left (a letter, or anything read as one), from the
// right (the right-to-left characters), as a digit (which follows what stands before it), or with whatever
// stands around it (spaces, punctuation and signs). By its bidirectional class and by nothing else: what a
// character is read as says nothing about where a screen puts it.
func kindOf(codePoint rune) side {
	if codePoint < 0x80 {
		if (codePoint >= 'A' && codePoint <= 'Z') || (codePoint >= 'a' && codePoint <= 'z') {
			return sideLeft
		}
		if codePoint >= '0' && codePoint <= '9' {
			return sideDigit
		}
		return sideNeutral
	}
	switch {
	case runeIn(RightToLeftMarks, codePoint) || InRanges(codePoint, RightToLeft):
		return sideRight
	case codePoint == LeftToRightMark || InRanges(codePoint, LeftToRight):
		return sideLeft
	case InRanges(codePoint, EuropeanNumbers):
		return sideDigit
	}
	return sideNeutral
}

// segment is a stretch of a line: a part (side left or right), or what stands between two parts or at an end
// of the line (side neutral).
type segment struct {
	from, to int
	side     side
}

// segmentsOf cuts one line into its parts (SPEC.md, "The order a screen shows"). Every character has a side: a
// letter the left, a right-to-left character the right, a digit the side of the last letter or right-to-left
// character before it (of the first one of the line when none stands before it; the left when the line has
// none), and a mark the side of what it stands on. A part is a longest run of characters of one side, with what
// stands between them. What stands between two parts, and at the ends of the line, belongs to neither.
func segmentsOf(line []rune, spans []byte, offset int) (segments []segment, first side, parts int) {
	sides := make([]side, len(line))
	first = sideNeutral
	for i, point := range line {
		// A placeholder takes no side: a phone puts something there as a piece of its own
		kind := sideNeutral
		if spans[offset+i] == 0 {
			kind = kindOf(point)
		}
		sides[i] = kind
		if first == sideNeutral && (kind == sideLeft || kind == sideRight) {
			first = kind
		}
	}
	last := first
	if last == sideNeutral {
		last = sideLeft
	}
	for i, point := range line {
		switch {
		case i > 0 && point >= 0x300 && InRanges(point, NonspacingMarks):
			sides[i] = sides[i-1]
		case sides[i] == sideDigit:
			sides[i] = last
		case sides[i] != sideNeutral:
			last = sides[i]
		}
	}
	at := 0
	for at < len(line) {
		if sides[at] == sideNeutral {
			end := at
			for end < len(line) && sides[end] == sideNeutral {
				end++
			}
			segments = append(segments, segment{from: at, to: end, side: sideNeutral})
			at = end
			continue
		}
		current := sides[at]
		end := at + 1
		for next := end; next < len(line); next++ {
			if sides[next] == sideNeutral {
				continue
			}
			if sides[next] != current {
				break
			}
			end = next + 1
		}
		segments = append(segments, segment{from: at, to: end, side: current})
		parts++
		at = end
	}
	return segments, first, parts
}

// unit is a placeholder whole, or one character with the marks and invisible characters that follow it.
type unit struct {
	points      []rune
	placeholder bool
}

// unitsOf cuts a stretch of a line into units. spans marks the placeholders of the stretch (1 for a `{`, 2 for
// what follows it).
func unitsOf(stretch []rune, spans []byte) []unit {
	var units []unit
	for i, point := range stretch {
		switch {
		case spans[i] == 1:
			units = append(units, unit{points: []rune{point}, placeholder: true})
		case len(units) > 0 && (spans[i] == 2 || (point >= 0x80 && (isMark(point) || InRanges(point, FoldRemove)))):
			tail := &units[len(units)-1]
			tail.points = append(tail.points, point)
		default:
			units = append(units, unit{points: []rune{point}})
		}
	}
	return units
}

// mirrored is a right-to-left part as a screen sets it, read from the left: its units in reverse, with every
// number kept as it is. A number is a run of digits, with any one of `+ - , . / :` that has a digit directly on
// both sides.
func mirrored(part []rune, spans []byte) []rune {
	type numberUnit struct {
		points []rune
		digit  bool
		joiner bool
	}
	cut := unitsOf(part, spans)
	units := make([]numberUnit, len(cut))
	for i, item := range cut {
		point := item.points[0]
		units[i] = numberUnit{
			points: item.points,
			digit:  !item.placeholder && digitLike(point),
			joiner: !item.placeholder && point < 0x80 && hasRune(NumberJoiners, point),
		}
	}
	digitAt := func(i int) bool { return i >= 0 && i < len(units) && units[i].digit }
	var atoms [][]rune
	for i, item := range units {
		joins := (item.digit && i > 0 && (units[i-1].digit || (units[i-1].joiner && digitAt(i-2)))) ||
			(item.joiner && digitAt(i-1) && digitAt(i+1))
		if joins && len(atoms) > 0 {
			atoms[len(atoms)-1] = append(atoms[len(atoms)-1], item.points...)
		} else {
			atoms = append(atoms, append([]rune(nil), item.points...))
		}
	}
	out := make([]rune, 0, len(part))
	for i := len(atoms) - 1; i >= 0; i-- {
		out = append(out, atoms[i]...)
	}
	return out
}

// turnedGap is what stands between two parts of a line that is set from the other side: it runs the other way
// too, so its units stand in reverse order. That puts a placeholder on the other side of a full stop next to it.
func turnedGap(gap []rune, spans []byte) []rune {
	units := unitsOf(gap, spans)
	out := make([]rune, 0, len(gap))
	for i := len(units) - 1; i >= 0; i-- {
		out = append(out, units[i].points...)
	}
	return out
}

// DisplayOrders are the orders a text with right-to-left characters is read in besides the one it was sent in.
type DisplayOrders struct {
	// FromLeft is the text as an eye reads it from the left: with every line set from its first letter or
	// right-to-left character, with every line set from the left, and with every line set from the right. Those
	// that differ.
	FromLeft []string
	// FromRight is the text as an eye reads it from the right, where that differs from the order it was sent in.
	FromRight []string
}

// DisplayOrdersOf gives the orders a screen shows a text in (SPEC.md, "The order a screen shows"). A screen sets
// every line by itself. In a line set from the right, the parts that run from the left stand in reverse order;
// in a line set from the left, an eye that reads from the right meets the parts in reverse order. What stands
// between the parts of such a line runs the other way with them. A placeholder (`{`, one of the five names,
// `}`, as the text was sent) takes no side and stays whole.
//
// TypeScript: displayOrders.
//
//	orders := DisplayOrdersOf("־P־")
//	_ = orders.FromLeft
func DisplayOrdersOf(value string) DisplayOrders {
	points := []rune(value)
	// For each character: 0, or 1 for the `{` of a placeholder and 2 for the rest of it
	spans := make([]byte, len(points))
	for i := 0; i < len(points); i++ {
		if points[i] != '{' {
			continue
		}
		end, _, ok := placeholderAt(points, i)
		if !ok {
			continue
		}
		spans[i] = 1
		for j := i + 1; j < end; j++ {
			spans[j] = 2
		}
		i = end - 1
	}
	// 0: from the left, each line from its first strong character; 1: every line from the left; 2: every line
	// from the right; 3: from the right, each line from its first strong character; 4: from the right, every
	// line from the left
	out := make([][]rune, 5)
	start := 0
	for at := 0; at <= len(points); at++ {
		end := at == len(points) || hasRune(LineEnds, points[at])
		if !end {
			continue
		}
		line := points[start:at]
		segments, first, parts := segmentsOf(line, spans, start)
		piece := func(item segment, turn, mirror bool) []rune {
			stretch := line[item.from:item.to]
			marked := spans[start+item.from : start+item.to]
			if item.side == sideNeutral {
				if turn {
					return turnedGap(stretch, marked)
				}
				return stretch
			}
			if mirror && item.side == sideRight {
				return mirrored(stretch, marked)
			}
			return stretch
		}
		// A line of one part has nothing to put in another order but what stands around the part. A screen
		// sets a line whose one part runs from the right from the right: what was sent before the part is shown
		// after it
		alone := false
		if parts == 1 {
			for _, item := range segments {
				if item.side == sideRight {
					alone = true
				}
			}
		}
		write := func(target []rune, turn, mirror bool) []rune {
			if turn && (parts >= 2 || (mirror && alone)) {
				for i := len(segments) - 1; i >= 0; i-- {
					target = append(target, piece(segments[i], true, mirror)...)
				}
			} else {
				for _, item := range segments {
					target = append(target, piece(item, false, mirror)...)
				}
			}
			return target
		}
		out[0] = write(out[0], first == sideRight, true)
		out[1] = write(out[1], false, true)
		out[2] = write(out[2], true, true)
		out[3] = write(out[3], first == sideLeft, false)
		out[4] = write(out[4], true, false)
		if at < len(points) {
			for i := range out {
				out[i] = append(out[i], points[at])
			}
		}
		start = at + 1
	}
	texts := make([]string, len(out))
	for i, item := range out {
		texts[i] = string(item)
	}
	orders := DisplayOrders{FromLeft: []string{}, FromRight: []string{}}
	for _, item := range texts[:3] {
		if !contains(orders.FromLeft, item) {
			orders.FromLeft = append(orders.FromLeft, item)
		}
	}
	for _, item := range texts[3:] {
		if item != value && !contains(orders.FromRight, item) {
			orders.FromRight = append(orders.FromRight, item)
		}
	}
	return orders
}

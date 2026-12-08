package coral

// Callers validate nonnegative cursors and positive limits. Cap the remaining
// count before adding it so even a maximum-sized cursor cannot overflow.
func pageBounds(total, cursor, limit int) (start, end int, next any) {
	start = min(cursor, total)
	end = start + min(limit, total-start)
	if end < total {
		next = end
	}
	return
}

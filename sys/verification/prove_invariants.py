"""Check arithmetic, ownership, cache, link, and selection models."""

import argparse
import hashlib
import json
from pathlib import Path

import z3


SOURCES = {
    "src/drafts.ts": "12bb62aff179174ac16c8f24cfb162d906e467c52bb2a1e740bd21ec9de433da",
    "src/live-markdown.ts": "01c57ca4ace1d06a43db7579d5ef37d8d4a22991777557f9d589f4ecfa8932ed",
}

RUST_LINK_KEYS_SHA256 = "009683f0abd007d860a69aa3ab58949a19420265058e24b5d9caf9f0e1550572"

RUST_PAGE_BOUNDS = """pub fn page_bounds(total: usize, cursor: usize, limit: usize) -> (usize, usize, Option<usize>) {
    let start = cursor.min(total);
    let end = start + limit.min(total - start);
    (start, end, (end < total).then_some(end))
}"""

RUST_READ_BOUNDS = """        if offset > end - begin {
            return Err(Error::new(400, "offset 超出文档范围"));
        }
        let start = begin + offset;
        let mut finish = start + max_chars.min(end - start);
        if finish < end
            && finish > start
            && (0xd800..=0xdbff).contains(&units[finish - 1])
            && (0xdc00..=0xdfff).contains(&units[finish])
        {
            if finish - start == 1 {
                finish += 1;
            } else {
                finish -= 1;
            }
        }"""

RUST_CHUNK_POLICY = """    let workers = std::thread::available_parallelism()
        .map_or(1, usize::from)
        .min(4)
        .min(entries.len());
    if workers < 2 {
        return Ok(vec![operation(entries)?]);
    }"""

RUST_CHUNK_WIDTH = ".chunks(entries.len().div_ceil(workers))"

READ_EPOCH_FORMULAS = {
    "rust/web.rs::App::reads": "    reads: Mutex<Registry>,",
    "rust/web.rs::App::new_reads": "        let reads = Mutex::new(registry.cached_reads());",
    "rust/web.rs::App::execute": """    pub fn execute<T>(
        &self,
        write: bool,
        operation: impl FnOnce(&Registry) -> Result<T>,
    ) -> Result<T> {
        if write {
            let _guard = self.gate.write().unwrap();
            let _file = self.write_lock().inspect_err(|_| self.reset_reads())?;
            let result = operation(&self.registry.scoped(false));
            self.reset_reads();
            result
        } else {
            let _guard = self.gate.read().unwrap();
            operation(&self.read_scope())
        }
    }""",
    "rust/web.rs::App::read_scope": """    fn read_scope(&self) -> Registry {
        self.reads.lock().unwrap().scoped(true)
    }""",
    "rust/web.rs::App::reset_reads": """    fn reset_reads(&self) {
        *self.reads.lock().unwrap() = self.registry.cached_reads();
    }""",
    "rust/web.rs::App::refresh": """    pub fn refresh(&self) {
        let _guard = self.gate.write().unwrap();
        self.reset_reads();
    }""",
    "rust/vault.rs::ReadCache": """#[derive(Default)]
struct ReadCache {
    vaults: Option<Vec<Vault>>,
    scans: HashMap<(String, PathBuf), Arc<Scan>>,
    browses: HashMap<(String, PathBuf, String), Browse>,
    documents: HashMap<(String, PathBuf), Document>,
    renderings: HashMap<String, CachedRendering>,
}""",
    "rust/vault.rs::Registry::scoped": """    pub fn scoped(&self, read_only: bool) -> Self {
        Self {
            config: self.config.clone(),
            cache: self.cache.clone(),
            digests: self.digests.clone(),
            scans: read_only.then(|| Mutex::new(HashMap::new())),
            reads: if read_only { self.reads.clone() } else { None },
        }
    }""",
    "rust/vault.rs::Registry::cached_reads": """    pub(crate) fn cached_reads(&self) -> Self {
        let mut registry = self.scoped(true);
        registry.reads = Some(Arc::new(Mutex::new(ReadCache::default())));
        registry
    }""",
    "rust/vault.rs::document_fill": "        reads.documents.insert(key, document.clone());",
}


BACKLINK_ADJACENT_FORMULAS = {
    "rust/views.rs::adjacent_backlinks": """        let targets: HashSet<_> = family.versions.iter().map(|d| d.uri.clone()).collect();
        let mut backlinks = vec![];
        let mut seen = HashSet::new();
        for other in &scan.documents {
            let mut previous = None;
            if other.wiki_targets().iter().any(|t| {
                if previous == Some(t) {
                    return false;
                }
                previous = Some(t);
                links
                    .resolve(t, Some(other), false)
                    .is_some_and(|d| targets.contains(&d.uri))
            }) {
                let primary = &scan.groups[&other.uri].primary;
                if primary.uri != family.primary.uri && seen.insert(primary.uri.clone()) {
                    backlinks.push(primary);
                }
            }
        }
""",
}


def minimum(a, b):
    return z3.If(a < b, a, b)


def unsigned_minimum(a, b):
    return z3.If(z3.ULT(a, b), a, b)


def arithmetic_models(bits):
    total, cursor, limit = z3.BitVecs("total cursor limit", bits)
    valid = [total >= 0, cursor >= 0, limit > 0]
    start = minimum(cursor, total)
    end = start + minimum(limit, total - start)
    bad = z3.Or(start < 0, end < start, end > total, end - start > limit,
                z3.And(end < total, end <= start),
                z3.And(cursor >= total, z3.Or(start != total, end != total)))
    solver = z3.Solver()
    solver.add(*valid, bad)
    yield f"page_bounds_{bits}", solver, z3.unsat

    solver = z3.Solver()
    solver.add(total == 1, cursor == (1 << (bits - 1)) - 1, limit == 100,
               minimum(cursor + limit, total) < 0)
    yield f"old_cursor_overflow_{bits}", solver, z3.sat

    begin, stop, offset, count = z3.BitVecs("begin stop offset count", bits)
    valid_read = [begin >= 0, stop >= begin, offset >= 0,
                  offset <= stop - begin, count >= 1, count <= 64000]
    first = begin + offset
    last = first + minimum(count, stop - first)
    crossing_pair = z3.Bool("crossing_pair")
    adjusted = z3.If(crossing_pair, z3.If(last - first == 1, last + 1, last - 1), last)
    solver = z3.Solver()
    solver.add(*valid_read, z3.Implies(crossing_pair, z3.And(last > first, last < stop)),
               z3.Or(first < begin, first > stop, last < first, last > stop,
                     adjusted < first, adjusted > stop,
                     z3.And(first < stop, adjusted <= first)))
    yield f"read_bounds_and_progress_{bits}", solver, z3.unsat

    solver = z3.Solver()
    solver.add(begin == 1, stop == 10, offset == (1 << (bits - 1)) - 1,
               begin + offset <= stop, begin + offset < 0)
    yield f"old_heading_offset_overflow_{bits}", solver, z3.sat


def rust_page_models(bits):
    total, cursor, limit = z3.BitVecs("rust_total rust_cursor rust_limit", bits)
    start = unsigned_minimum(cursor, total)
    remaining = total - start
    end = start + unsigned_minimum(limit, remaining)
    solver = z3.Solver()
    solver.add(z3.Or(
        z3.UGT(start, end), z3.UGT(end, total), z3.UGT(end - start, limit),
        z3.And(limit != 0, z3.ULT(end, total), z3.ULE(end, start)),
        z3.And(z3.UGE(cursor, total), z3.Or(start != total, end != total)),
    ))
    yield f"rust_unsigned_page_bounds_{bits}", solver, z3.unsat

    solver = z3.Solver()
    solver.add(total == 1, cursor == 0, limit == 0, end == start, z3.ULT(end, total))
    yield f"rust_zero_limit_no_progress_{bits}", solver, z3.sat


def rust_read_models(bits):
    begin, stop, offset, count = z3.BitVecs("rust_begin rust_stop rust_offset rust_count", bits)
    first = begin + offset
    last = first + unsigned_minimum(count, stop - first)
    crossing_pair = z3.Bool("rust_crossing_pair")
    adjusted = z3.If(crossing_pair, z3.If(last - first == 1, last + 1, last - 1), last)
    solver = z3.Solver()
    solver.add(
        z3.ULE(begin, stop), z3.ULE(offset, stop - begin),
        z3.UGE(count, 1), z3.ULE(count, 64000),
        z3.Implies(crossing_pair, z3.And(z3.UGT(last, first), z3.ULT(last, stop))),
        z3.Or(
            z3.ULT(first, begin), z3.UGT(first, stop),
            z3.ULT(last, first), z3.UGT(last, stop),
            z3.ULT(adjusted, first), z3.UGT(adjusted, stop),
            z3.And(z3.ULT(first, stop), z3.ULE(adjusted, first)),
        ),
    )
    yield f"rust_unsigned_read_bounds_{bits}", solver, z3.unsat


def ownership_models():
    payload = z3.Array("payload", z3.IntSort(), z3.IntSort())
    owner = z3.Array("owner", z3.IntSort(), z3.IntSort())
    actor, entry, victim, previous, fresh, value = z3.Ints("actor entry victim previous fresh value")
    foreign = [owner[victim] != actor, payload[victim] != 0]
    removed = z3.If(owner[entry] == actor, z3.Store(payload, entry, 0), payload)
    solver = z3.Solver()
    solver.add(*foreign, removed[victim] != payload[victim])
    yield "draft_remove_preserves_foreign_model", solver, z3.unsat

    written = z3.Store(z3.Store(payload, fresh, value), previous, 0)
    solver = z3.Solver()
    solver.add(*foreign, owner[previous] == actor, payload[fresh] == 0,
               written[victim] != payload[victim])
    yield "draft_replace_preserves_foreign_model", solver, z3.unsat

    # Fresh IDs and owned previous entries are necessary model assumptions.
    solver = z3.Solver()
    solver.add(*foreign, fresh == victim, value != payload[victim],
               z3.Store(payload, fresh, value)[victim] != payload[victim])
    yield "draft_id_collision_counterexample", solver, z3.sat


def rust_chunk_models():
    total, available = z3.Ints("chunk_total chunk_available")
    workers = minimum(minimum(available, 4), total)
    solver = z3.Solver()
    solver.add(total >= 0, total <= (1 << 64) - 1, available >= 1,
               z3.Or(workers < 0, workers > 4, workers > total,
                     z3.And(total < 2, workers >= 2),
                     z3.And(workers >= 2, total < 2)))
    yield "rust_chunk_worker_bounds", solver, z3.unsat

    for count in (2, 3, 4):
        width = total / count + z3.If(total % count == 0, 0, 1)
        valid = [total >= count, total <= (1 << 64) - 1]
        solver = z3.Solver()
        solver.add(*valid, z3.Or(width <= 0, width > total, total > count * width))
        yield f"rust_chunk_width_and_count_{count}", solver, z3.unsat

        entry = z3.Int("chunk_entry")
        index = z3.IntVal(count - 1)
        begin = (count - 1) * width
        for block in reversed(range(count - 1)):
            inside = entry < (block + 1) * width
            index = z3.If(inside, block, index)
            begin = z3.If(inside, block * width, begin)
        end = minimum(begin + width, total)
        solver = z3.Solver()
        solver.add(*valid, entry >= 0, entry < total,
                   z3.Or(index < 0, index >= count, begin < 0,
                         entry < begin, entry >= end, end > total))
        yield f"rust_chunk_entry_coverage_{count}", solver, z3.unsat

        reversed_or_overlapping = []
        for left in range(count):
            for right in range(left + 1, count):
                left_begin, right_begin = left * width, right * width
                left_end = minimum(left_begin + width, total)
                reversed_or_overlapping.append(z3.And(
                    left_begin < total, right_begin < total,
                    z3.Or(left_begin >= right_begin, left_end > right_begin)))
        solver = z3.Solver()
        solver.add(*valid, z3.Or(*reversed_or_overlapping))
        yield f"rust_chunk_order_and_disjointness_{count}", solver, z3.unsat


def read_epoch_transition(epoch, refreshed, returned_write):
    return z3.If(z3.Or(refreshed, returned_write), epoch + 1, epoch)


def rust_read_epoch_models():
    epoch, now = z3.Ints("read_epoch read_now")
    next_epoch = read_epoch_transition(epoch, False, False)
    solver = z3.Solver()
    solver.add(epoch >= 0, now >= 0, next_epoch != epoch)
    yield "read_epoch_normal_read_initial", solver, z3.unsat

    read_count, prefix_epoch, prior_time = z3.Ints(
        "read_count read_prefix_epoch read_prior_time")
    next_count = read_count + 1
    after_read = read_epoch_transition(prefix_epoch, False, False)
    solver = z3.Solver()
    solver.add(epoch >= 0, read_count >= 0, prefix_epoch == epoch,
               prior_time >= 0, now >= 0,
               z3.Or(after_read != epoch, next_count <= read_count))
    yield "read_epoch_normal_read_inductive_step", solver, z3.unsat

    returned, succeeded = z3.Bools("write_returned write_succeeded")
    empty = z3.K(z3.IntSort(), z3.IntVal(0))
    prior = z3.Array("read_prior_cache", z3.IntSort(), z3.IntSort())
    probe = z3.Int("read_probe")
    refreshed = z3.Bool("read_explicit_refresh")
    refresh_epoch = read_epoch_transition(epoch, refreshed, False)
    refreshed_cache = z3.If(refreshed, empty, prior)
    solver = z3.Solver()
    solver.add(epoch >= 0, refreshed,
               z3.Or(refresh_epoch == epoch, refreshed_cache[probe] != 0))
    yield "read_epoch_explicit_refresh_invalidates", solver, z3.unsat

    reset_epoch = read_epoch_transition(epoch, False, returned)
    reset_cache = z3.If(returned, empty, prior)
    solver = z3.Solver()
    solver.add(epoch >= 0, returned,
               z3.Or(reset_epoch == epoch, reset_cache[probe] != 0))
    yield "read_epoch_write_result_invalidates", solver, z3.unsat

    locked = z3.Bool("read_write_lock_acquired")
    completed = z3.Or(z3.Not(locked), returned)
    reset_required = z3.Or(z3.Not(locked), z3.And(locked, returned))
    completed_epoch = read_epoch_transition(epoch, False, reset_required)
    completed_cache = z3.If(reset_required, empty, prior)
    solver = z3.Solver()
    solver.add(epoch >= 0, completed,
               z3.Or(completed_epoch == epoch, completed_cache[probe] != 0))
    yield "read_epoch_write_lock_or_operation_result_invalidates", solver, z3.unsat

    old_lock_epoch = read_epoch_transition(epoch, False, z3.And(locked, returned))
    solver = z3.Solver()
    solver.add(epoch >= 0, z3.Not(locked), z3.Not(returned), old_lock_epoch == epoch,
               old_lock_epoch != completed_epoch)
    yield "read_epoch_old_lock_error_counterexample", solver, z3.sat

    entry_sort = z3.ArraySort(z3.IntSort(), z3.IntSort())
    caches = z3.Array("retained_epoch_caches", z3.IntSort(), entry_sort)
    old, fresh, key, value, observed = z3.Ints(
        "retained_old retained_fresh retained_key retained_value retained_observed")
    fresh_contents = z3.Array("retained_fresh_contents", z3.IntSort(), z3.IntSort())
    installed = z3.Store(caches, fresh, fresh_contents)
    late_fill = z3.Store(installed, old, z3.Store(installed[old], key, value))
    solver = z3.Solver()
    solver.add(old != fresh, late_fill[fresh][observed] != installed[fresh][observed])
    yield "read_epoch_retained_scope_isolation", solver, z3.unsat

    created, expiry_delay = z3.Ints("read_mutant_created read_mutant_expiry_delay")
    timer_epoch = z3.If(now - created >= expiry_delay, epoch + 1, epoch)
    solver = z3.Solver()
    solver.add(epoch >= 0, created >= 0, expiry_delay > 0,
               now >= created + expiry_delay, timer_epoch != next_epoch)
    yield "read_epoch_timer_expiry_mutant", solver, z3.sat

    success_only_epoch = z3.If(z3.And(returned, succeeded), epoch + 1, epoch)
    solver = z3.Solver()
    solver.add(epoch >= 0, returned, z3.Not(succeeded), success_only_epoch != reset_epoch)
    yield "read_epoch_success_only_reset_mutant", solver, z3.sat

    redirected_fill = z3.Store(installed, fresh, z3.Store(installed[fresh], key, value))
    solver = z3.Solver()
    solver.add(old != fresh, value != installed[fresh][key],
               redirected_fill[fresh][key] != installed[fresh][key])
    yield "read_epoch_redirected_old_fill_mutant", solver, z3.sat


def rust_adjacent_backlink_models():
    target_sort = z3.DeclareSort("AdjacentBacklinkTarget")
    predicate = z3.Function("adjacent_backlink_matches", target_sort, z3.BoolSort())
    original, optimized, has_previous = z3.Bools(
        "adjacent_original adjacent_optimized adjacent_has_previous")
    previous, current = z3.Consts("adjacent_previous adjacent_current", target_sort)

    def invariant(original_any, optimized_any, has_value, value):
        return z3.And(
            original_any == optimized_any,
            z3.Implies(has_value, z3.Implies(predicate(value), original_any)),
        )

    solver = z3.Solver()
    solver.add(z3.Not(invariant(False, False, False, previous)))
    yield "rust_adjacent_backlink_initial", solver, z3.unsat

    duplicate = z3.And(has_previous, current == previous)
    next_original = z3.Or(original, predicate(current))
    next_optimized = z3.Or(optimized, z3.And(z3.Not(duplicate), predicate(current)))
    next_previous = z3.If(duplicate, previous, current)
    solver = z3.Solver()
    solver.add(
        invariant(original, optimized, has_previous, previous),
        z3.Not(invariant(next_original, next_optimized, True, next_previous)),
    )
    yield "rust_adjacent_backlink_inductive_step", solver, z3.unsat

    solver = z3.Solver()
    solver.add(
        invariant(original, optimized, has_previous, previous),
        z3.Not(original), predicate(current), duplicate,
    )
    yield "rust_adjacent_backlink_first_match_is_not_skipped", solver, z3.unsat

    first_value, second_value = z3.Bools(
        "adjacent_unstable_first_value adjacent_unstable_second_value")
    first_target, second_target = z3.Consts(
        "adjacent_unstable_first_target adjacent_unstable_second_target", target_sort)
    unstable_original = z3.Or(first_value, second_value)
    unstable_optimized = z3.Or(
        first_value, z3.And(second_target != first_target, second_value))
    solver = z3.Solver()
    solver.add(
        first_target == second_target, z3.Not(first_value), second_value,
        unstable_original != unstable_optimized,
    )
    yield "rust_adjacent_backlink_unstable_predicate_counterexample", solver, z3.sat

    source_sort = z3.DeclareSort("AdjacentBacklinkSource")
    source_a, source_b = z3.Consts("adjacent_source_a adjacent_source_b", source_sort)
    contextual_predicate = z3.Function(
        "adjacent_contextual_matches", source_sort, target_sort, z3.BoolSort())
    inherited_previous, source_b_target = z3.Consts(
        "adjacent_inherited_previous adjacent_source_b_target", target_sort)
    source_b_original = contextual_predicate(source_b, source_b_target)
    source_b_optimized = z3.And(
        source_b_target != inherited_previous,
        contextual_predicate(source_b, source_b_target),
    )
    solver = z3.Solver()
    solver.add(
        source_a != source_b, inherited_previous == source_b_target,
        z3.Not(contextual_predicate(source_a, inherited_previous)),
        contextual_predicate(source_b, source_b_target),
        source_b_original != source_b_optimized,
    )
    yield "rust_adjacent_backlink_cross_source_previous_counterexample", solver, z3.sat


def rust_link_key_models():
    current, last = z3.Ints("link_current_document link_last_document")
    seen, occurrence = z3.Bools("link_seen_in_document link_key_occurrence")
    valid = z3.And(current >= 0, last >= -1, last <= current,
                   seen == (last == current))
    old_append = z3.And(occurrence, z3.Not(seen))
    new_append = z3.And(occurrence, last != current)
    following_last = z3.If(occurrence, current, last)
    following_seen = z3.Or(seen, occurrence)
    initial = z3.Solver()
    initial.add(current >= 0, last >= -1, last < current,
                z3.BoolVal(False) != (last == current))
    decision = z3.Solver()
    decision.add(valid, old_append != new_append)
    transition = z3.Solver()
    transition.add(valid, following_seen != (following_last == current))
    next_document = z3.Solver()
    next_document.add(valid, following_last == current + 1)
    reused_identity = z3.Solver()
    reused_identity.add(current >= 0, last == current, z3.Not(seen),
                        occurrence, old_append != new_append)
    return [
        ("rust_link_key_initial", initial, z3.unsat),
        ("rust_link_key_append_decision", decision, z3.unsat),
        ("rust_link_key_transition", transition, z3.unsat),
        ("rust_link_key_next_document", next_document, z3.unsat),
        ("rust_link_key_reused_identity", reused_identity, z3.sat),
    ]


def live_selection_models():
    start, end, entry = z3.Ints("selection_tree_start selection_tree_end selection_tree_entry")
    middle = (start + end) / 2
    solver = z3.Solver()
    solver.add(
        start >= 0, start < end, end <= (1 << 32) - 1,
        z3.Or(
            middle < start, middle >= end,
            middle - start >= end - start,
            end - middle - 1 >= end - start,
            z3.And(entry >= start, entry < end, z3.Not(z3.Or(
                z3.And(entry >= start, entry < middle), entry == middle,
                z3.And(entry > middle, entry < end),
            ))),
        ),
    )
    yield "live_selection_midpoint_partition_and_progress", solver, z3.unsat

    node_to, left_max, right_max = z3.Ints(
        "selection_node_to selection_left_max selection_right_max")
    subtree_max = z3.If(node_to > left_max, node_to, left_max)
    subtree_max = z3.If(subtree_max > right_max, subtree_max, right_max)
    solver = z3.Solver()
    solver.add(node_to >= 0, left_max == -1, right_max == -1,
               subtree_max != node_to)
    yield "live_selection_max_to_leaf", solver, z3.unsat

    member_to = z3.Int("selection_member_to")
    side = z3.Int("selection_member_side")
    solver = z3.Solver()
    solver.add(
        node_to >= 0, left_max >= -1, right_max >= -1,
        member_to >= 0, side >= -1, side <= 1,
        z3.Implies(side == -1, member_to <= left_max),
        z3.Implies(side == 0, member_to == node_to),
        z3.Implies(side == 1, member_to <= right_max),
        z3.Or(
            subtree_max < node_to, subtree_max < left_max,
            subtree_max < right_max, member_to > subtree_max,
            z3.And(subtree_max != node_to, subtree_max != left_max,
                   subtree_max != right_max),
        ),
    )
    yield "live_selection_max_to_inductive_step", solver, z3.unsat

    item_from, item_to, query_from, query_to, maximum = z3.Ints(
        "selection_item_from selection_item_to selection_query_from selection_query_to selection_maximum")
    valid = [item_from >= 0, item_to >= item_from, query_from >= 0,
             query_to >= query_from, item_to <= (1 << 53) - 1,
             query_to <= (1 << 53) - 1]
    selected = z3.And(query_from <= item_to, query_to >= item_from)
    closed = z3.And(z3.Not(item_from > query_to), item_to >= query_from)
    solver = z3.Solver()
    solver.add(*valid, selected != closed)
    yield "live_selection_closed_query_matches_selected", solver, z3.unsat

    solver = z3.Solver()
    solver.add(*valid, item_to <= maximum, maximum < query_from, selected)
    yield "live_selection_max_to_subtree_pruning", solver, z3.unsat

    node_from = z3.Int("selection_node_from")
    solver = z3.Solver()
    solver.add(*valid, item_from >= node_from, node_from > query_to, selected)
    yield "live_selection_sorted_node_and_right_pruning", solver, z3.unsat

    left_hit = z3.And(side == -1, selected)
    right_hit = z3.And(side == 1, selected)
    node_hit = z3.And(side == 0, node_to >= query_from)
    visited = z3.If(
        maximum < query_from, False,
        z3.Or(left_hit, z3.If(node_from > query_to, False,
                             z3.Or(node_hit, right_hit))),
    )
    solver = z3.Solver()
    solver.add(
        *valid, node_from >= 0, node_to >= node_from,
        maximum >= node_to, maximum >= item_to,
        side >= -1, side <= 1,
        z3.Implies(side == -1, item_from <= node_from),
        z3.Implies(side == 0, z3.And(item_from == node_from, item_to == node_to)),
        z3.Implies(side == 1, item_from >= node_from),
        visited != selected,
    )
    yield "live_selection_visit_inductive_step", solver, z3.unsat

    active, linear, indexed_hit, linear_hit = z3.Bools(
        "selection_active selection_linear selection_indexed_hit selection_linear_hit")
    solver = z3.Solver()
    solver.add(active == False, linear == False, active != linear)
    yield "live_selection_range_union_initial", solver, z3.unsat

    solver = z3.Solver()
    solver.add(active == linear, indexed_hit == linear_hit,
               z3.Or(active, indexed_hit) != z3.Or(linear, linear_hit))
    yield "live_selection_range_union_inductive_step", solver, z3.unsat

    solver = z3.Solver()
    solver.add(*valid, item_from < item_to, query_from == item_to,
               query_to == query_from, maximum == item_to,
               maximum <= query_from, z3.Not(maximum < query_from), selected)
    yield "live_selection_end_cursor_nonstrict_prune_counterexample", solver, z3.sat

    solver = z3.Solver()
    solver.add(*valid, item_from < item_to, query_from == item_from,
               query_to == query_from, item_from >= query_to,
               z3.Not(item_from > query_to), selected)
    yield "live_selection_start_cursor_nonstrict_prune_counterexample", solver, z3.sat

    strict_overlap = z3.And(query_from < item_to, query_to > item_from)
    solver = z3.Solver()
    solver.add(*valid, item_from < item_to, query_from == item_to,
               query_to == query_from, selected, z3.Not(strict_overlap))
    yield "live_selection_strict_overlap_endpoint_counterexample", solver, z3.sat

    solver = z3.Solver()
    solver.add(*valid, node_from > query_to, item_from < node_from, selected)
    yield "live_selection_skip_left_before_node_check_counterexample", solver, z3.sat


def live_selection_boundary_models():
    start, end = z3.Ints("selection_empty_start selection_empty_end")
    active = z3.Bool("selection_empty_active")
    solver = z3.Solver()
    solver.add(start >= 0, end >= 0, start >= end,
               z3.If(start >= end, active, z3.Not(active)) != active)
    yield "live_selection_empty_query_preserves_active", solver, z3.unsat

    maximum_index = (1 << 32) - 1
    maximum_position = (1 << 53) - 1
    start, end = z3.Ints("selection_numeric_start selection_numeric_end")
    middle = (start + end) / 2
    solver = z3.Solver()
    solver.add(start >= 0, start < end, end <= maximum_index,
               z3.Or(start + end > 2 * maximum_index,
                     start + end > maximum_position,
                     2 * middle > start + end,
                     start + end >= 2 * (middle + 1)))
    yield "live_selection_midpoint_exact_integer_bounds", solver, z3.unsat

    first, second = z3.Ints("selection_numeric_first selection_numeric_second")
    solver = z3.Solver()
    solver.add(first >= 0, first <= maximum_position,
               second >= 0, second <= maximum_position,
               z3.Or(first - second < -maximum_position,
                     first - second > maximum_position))
    yield "live_selection_sort_difference_exact_integer_bounds", solver, z3.unsat

    items, blocks, item_id, block_index = z3.Ints(
        "selection_items_length selection_blocks_length selection_item_id selection_block_index")
    block_id = items + block_index
    solver = z3.Solver()
    solver.add(items >= 0, items <= maximum_index,
               blocks >= 0, blocks <= maximum_index,
               item_id >= 0, item_id < items,
               block_index >= 0, block_index < blocks,
               z3.Or(item_id == block_id, block_id > maximum_position,
                     item_id - block_id < -maximum_position,
                     item_id - block_id > maximum_position))
    yield "live_selection_ids_disjoint_and_exact_integer_bounds", solver, z3.unsat

    source_from, source_to, length, cursor = z3.Ints(
        "selection_frontmatter_from selection_frontmatter_to selection_doc_length selection_frontmatter_cursor")
    valid = [source_from >= 0, source_from < source_to,
             source_to < length, length <= maximum_position]
    reveal_to = source_to - 1
    selected = z3.And(cursor <= reveal_to, cursor >= source_from)
    solver = z3.Solver()
    solver.add(*valid, z3.Or(reveal_to < source_from,
                            reveal_to >= source_to,
                            reveal_to > maximum_position))
    yield "live_selection_frontmatter_reveal_bounds", solver, z3.unsat

    solver = z3.Solver()
    solver.add(*valid, cursor == source_to, selected)
    yield "live_selection_frontmatter_body_cursor_stays_compact", solver, z3.unsat

    solver = z3.Solver()
    solver.add(*valid, cursor >= source_from, cursor <= reveal_to,
               z3.Not(selected))
    yield "live_selection_frontmatter_source_cursor_reveals", solver, z3.unsat

    closing_dash = z3.Bool("selection_frontmatter_closing_dash")
    emits_properties = z3.And(closing_dash, source_to < length)
    solver = z3.Solver()
    solver.add(source_from >= 0, source_from < source_to,
               source_to == length, emits_properties)
    yield "live_selection_properties_only_has_no_compact_item", solver, z3.unsat

    full_replacement_selected = z3.And(cursor <= source_to, cursor >= source_from)
    solver = z3.Solver()
    solver.add(*valid, cursor == source_to,
               full_replacement_selected != selected)
    yield "live_selection_frontmatter_full_reveal_counterexample", solver, z3.sat


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, help="Save queries and results to this directory")
    args = parser.parse_args()
    root = Path(__file__).resolve().parents[1]
    for relative, expected in SOURCES.items():
        text = (root / relative).read_text(encoding="utf-8")
        actual = hashlib.sha256(text.encode("utf-8")).hexdigest()
        if actual != expected:
            raise SystemExit(f"Source changed: {relative}. Review model correspondence before updating its digest.")
    rust_source = (root / "rust/vault.rs").read_text(encoding="utf-8")
    rust_formulas = {"page_bounds": RUST_PAGE_BOUNDS, "read_bounds": RUST_READ_BOUNDS,
                     "chunk_policy": RUST_CHUNK_POLICY, "chunk_width": RUST_CHUNK_WIDTH}
    for name, formula in rust_formulas.items():
        if formula not in rust_source:
            raise SystemExit(f"Rust {name} changed. Review the unsigned model before updating its source formula.")
    for name, formula in {**READ_EPOCH_FORMULAS, **BACKLINK_ADJACENT_FORMULAS}.items():
        relative = name.split("::", 1)[0]
        if formula not in (root / relative).read_text(encoding="utf-8"):
            raise SystemExit(f"Rust {name} changed. Review the model before updating its source formula.")
    markdown_source = (root / "rust/markdown.rs").read_text(encoding="utf-8")
    start = markdown_source.index("pub struct Links")
    end = markdown_source.index("    pub fn resolve", start)
    if hashlib.sha256(markdown_source[start:end].encode("utf-8")).hexdigest() != RUST_LINK_KEYS_SHA256:
        raise SystemExit("Rust link keys changed. Review the identity model before updating its source digest.")
    if args.output:
        args.output.mkdir(parents=True, exist_ok=True)
    results = []
    models = [*arithmetic_models(32), *arithmetic_models(64),
              *rust_page_models(32), *rust_page_models(64),
              *rust_read_models(32), *rust_read_models(64), *ownership_models(),
              *rust_chunk_models(), *rust_read_epoch_models(), *rust_adjacent_backlink_models(),
              *rust_link_key_models(), *live_selection_models(), *live_selection_boundary_models()]
    for name, solver, expected in models:
        solver.set(timeout=60000)
        if args.output:
            (args.output / f"{name}.smt2").write_text(solver.to_smt2(), encoding="utf-8")
        actual = solver.check()
        result = {"name": name, "expected": str(expected), "actual": str(actual)}
        if actual == z3.sat:
            result["counterexample"] = {str(key): str(solver.model()[key]) for key in solver.model()}
        results.append(result)
        if actual != expected:
            raise SystemExit(f"Unexpected proof result: {result}")
    report = {
        "solver": z3.get_version_string(), "sources": SOURCES, "checks": results,
        "selection_scope": "The selection queries use mathematical integers, normalized nonnegative closed intervals, document positions at most 2^53-1, and completed array construction with indices at most 2^32-1. Empty visits preserve the prior active set; empty build children return -1. The leaf and per-child maximum queries support the maxTo invariant by induction on finite trees. The visit step assumes that invariant, from-sorted children, unique IDs, and correct child membership queries. It proves membership for one arbitrary interval, including the left visit before the node/right cutoff. Prefix OR induction covers that ID across every finite selection sequence. Numeric queries bound midpoint sums, integer floors, coordinate differences, and disjoint item/block IDs. Binary64 can exactly represent the bounded integers and half-integer midpoint values; that source correspondence is a manual argument, not an IEEE or JavaScript runtime proof. Frontmatter queries assume valid parsed source bounds and the closing-DashLine predicate. They model the reveal interval [from,to-1], body and source cursors, and the absence of a compact item when properties reach the document end. The replacement range [from,to) and inclusive:false stay distinct from reveal selection. The full-reveal SAT mutant makes a body-boundary cursor reveal properties. Other SAT mutants show that nonstrict pruning, strict overlap, or skipping the left child can omit selected intervals. The current source hash binds manually translated formulas. No JavaScript compiler, sorting implementation, Set implementation, signature serialization, syntax parser, decoration mapping, editor transition, IME behavior, resource exhaustion, or whole-program proof is supplied.",
        "source_functions": {
            "rust/markdown.rs::Links::new": RUST_LINK_KEYS_SHA256,
            **{f"rust/vault.rs::{name}": hashlib.sha256(formula.encode("utf-8")).hexdigest()
               for name, formula in rust_formulas.items()},
            **{name: hashlib.sha256(formula.encode("utf-8")).hexdigest()
               for name, formula in {**READ_EPOCH_FORMULAS, **BACKLINK_ADJACENT_FORMULAS}.items()},
        },
        "scope": "Link-key models fix one arbitrary key and assume exact byte equality, independent map entries, increasing unique document identities, and last=-1 for an empty entry. The initial, per-occurrence and next-document checks support induction for every finite document/key sequence. Append decisions match the old per-document set under that invariant. Reused identities give a SAT boundary. Rust Document slice positions are distinct nonzero objects; the mapping from pointer equality to model identities and string-library behavior remains manually reviewed. These queries do not prove Rust, hash maps, UTF-8 slicing, URI resolution, allocation or filesystem behavior. Arithmetic, ownership, atomic read-epoch transitions, and adjacent-backlink induction models only. Backlink models assume a fixed source and target family with a stable predicate and full target equality. They prove prefix any equivalence and preserve the first match by induction. They do not mechanically prove resolver purity, library string equality, or outer output behavior. Chunk models use mathematical integers up to the 64-bit usize maximum, positive available parallelism, and Rust div_ceil semantics. Read epochs use distinct logical cache identities and unbounded integer read counts and times. The initial and inductive queries retain identity for every finite sequence of normal reads, independent of time. Explicit refresh and normally returned writes install a distinct empty cache. The original write-result query assumes an acquired file lock and a normally returned Ok or Err, followed by the unconditional source reset. The additional branch query assumes an acquired write gate and models either a file-lock error or a normally returned operation result. The old-lock-error SAT query models the reproduced early return without cache replacement. Retained-scope isolation covers ReadCache maps, not shared parsed-document or digest caches. Models do not prove real clocks, thread lifetime, scheduling, deadlock freedom, filesystem conditions that cause lock failure, panic behavior, path or permission checks, recovery, or filesystem freshness. Source correspondence is manually reviewed and guarded by text fragments, not mechanically translated or verified.",
    }
    if args.output:
        (args.output / "results.json").write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")
    print(json.dumps(report, indent=2))


if __name__ == "__main__":
    main()

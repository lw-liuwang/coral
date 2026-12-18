import argparse
import hashlib
import json
from dataclasses import dataclass, replace
from pathlib import Path

import z3


EXPECTED_SHA256 = '5c3d0448649bd4bb9f603ab3c3fff4fe7ec97dfe3c0816325c314e9679b603c3'
DEFAULT_SOURCE = Path(__file__).resolve().parents[1] / 'src/editor-session.ts'


def source_bytes(source_path):
    return source_path.read_text(encoding='utf-8').encode('utf-8')


@dataclass(frozen=True)
class State:
    allocated: object
    current: object
    saved: object
    past: object
    past_length: object
    future: object
    future_length: object
    known: object
    cache: object


def symbols(prefix):
    token = z3.IntSort()
    return State(z3.Int(prefix + '_allocated'), z3.Int(prefix + '_current'),
                 z3.Int(prefix + '_saved'), z3.Array(prefix + '_past', token, token),
                 z3.Int(prefix + '_past_length'), z3.Array(prefix + '_future', token, token),
                 z3.Int(prefix + '_future_length'), z3.Array(prefix + '_known', token, z3.BoolSort()),
                 z3.Array(prefix + '_cache', token, token))


def owned(state, token):
    return z3.And(token >= 0, token < state.allocated)


def invariant(state, semantic):
    token, index = z3.Ints('invariant_token invariant_index')
    return z3.And(state.allocated >= 1, owned(state, state.current), owned(state, state.saved),
                  state.past_length >= 0, state.future_length >= 0,
                  z3.ForAll(index, z3.Implies(z3.And(index >= 0, index < state.past_length),
                                             owned(state, state.past[index]))),
                  z3.ForAll(index, z3.Implies(z3.And(index >= 0, index < state.future_length),
                                             owned(state, state.future[index]))),
                  z3.ForAll(token, z3.Implies(state.known[token],
                                             z3.And(owned(state, token), state.cache[token] == semantic[token]))))


def initial(semantic):
    zero = z3.IntVal(0)
    return State(z3.IntVal(1), zero, zero, z3.K(z3.IntSort(), zero), zero,
                 z3.K(z3.IntSort(), zero), zero, z3.Store(z3.K(z3.IntSort(), False), zero, True),
                 z3.Store(z3.K(z3.IntSort(), zero), zero, semantic[zero]))


def commit(state, semantic, has_source, joined):
    token = state.allocated
    return replace(state, allocated=token + 1, current=token,
                   past=z3.If(joined, state.past, z3.Store(state.past, state.past_length, state.current)),
                   past_length=z3.If(joined, state.past_length, state.past_length + 1),
                   future_length=z3.IntVal(0), known=z3.Store(state.known, token, has_source),
                   cache=z3.If(has_source, z3.Store(state.cache, token, semantic[token]), state.cache))


def representation(state):
    token = state.allocated
    return replace(state, allocated=token + 1, current=token,
                   saved=z3.If(state.saved == state.current, token, state.saved),
                   known=z3.Store(state.known, token, state.known[state.current]),
                   cache=z3.If(state.known[state.current],
                               z3.Store(state.cache, token, state.cache[state.current]), state.cache))


def materialize(state, token, exported):
    return replace(state, known=z3.Store(state.known, token, True),
                   cache=z3.Store(state.cache, token, z3.If(state.known[token], state.cache[token], exported[token])))


def undo(state):
    return replace(state, current=state.past[state.past_length - 1], past_length=state.past_length - 1,
                   future=z3.Store(state.future, state.future_length, state.current), future_length=state.future_length + 1)


def redo(state):
    return replace(state, current=state.future[state.future_length - 1], future_length=state.future_length - 1,
                   past=z3.Store(state.past, state.past_length, state.current), past_length=state.past_length + 1)


def active_equal(left, right, length):
    index = z3.Int('equal_index')
    return z3.ForAll(index, z3.Implies(z3.And(index >= 0, index < length), left[index] == right[index]))


def verify_source(source_path):
    source = source_bytes(source_path)
    digest = hashlib.sha256(source).hexdigest()
    if digest != EXPECTED_SHA256:
        raise SystemExit('Session source changed. Review model correspondence before updating its digest: ' + digest)
    return source, digest


def run(source_path=DEFAULT_SOURCE, directory=None):
    source, digest = verify_source(source_path)
    if directory:
        directory.mkdir(parents=True, exist_ok=True)
        (directory / 'editor-session.ts').write_bytes(source)
    semantic = z3.Array('semantic_source', z3.IntSort(), z3.IntSort())
    exported = z3.Array('pure_export', z3.IntSort(), z3.IntSort())
    state = symbols('before')
    held, submitted = z3.Ints('held submitted')
    joined = z3.Bool('joined')
    inv = invariant(state, semantic)
    results = []
    header = 'Z3 ' + z3.get_version_string() + '\nSource SHA-256 ' + digest + '\n'
    transcript = [header]

    def check(name, expected, assumptions, bad, description, fields=None):
        solver = z3.Solver()
        solver.set(timeout=15000)
        solver.add(*assumptions, bad)
        if directory:
            (directory / (name + '.smt2')).write_text(solver.to_smt2(), encoding='utf-8')
        preconditions_status = None
        if expected == 'unsat':
            preconditions = z3.Solver()
            preconditions.set(timeout=15000)
            preconditions.add(*assumptions)
            if directory:
                (directory / (name + '-preconditions.smt2')).write_text(preconditions.to_smt2(), encoding='utf-8')
            preconditions_status = str(preconditions.check())
        status = str(solver.check())
        result = {'name': name, 'expected': expected, 'actual': status,
                  'pass': status == expected and (preconditions_status is None or preconditions_status == 'sat'),
                  'preconditions_actual': preconditions_status,
                  'description': description, 'smt2': name + '.smt2'}
        lines = [name + ': ' + status + ' (expected ' + expected + ')', description]
        if preconditions_status is not None:
            lines.append('preconditions: ' + preconditions_status + ' (expected sat)')
        if status == 'sat':
            model = solver.model()
            result['model'] = str(model)
            result['witness'] = {key: str(model.eval(value, model_completion=True)) for key, value in (fields or {}).items()}
            lines.extend(['witness: ' + json.dumps(result['witness'], sort_keys=True), str(model)])
        elif status == 'unknown':
            result['reason_unknown'] = solver.reason_unknown()
            lines.append(result['reason_unknown'])
        text = '\n'.join(lines) + '\n'
        transcript.append(text)
        if directory:
            (directory / (name + '.txt')).write_text(text, encoding='utf-8')
        results.append(result)

    check('01_initial_invariant', 'unsat', [], z3.Not(invariant(initial(semantic), semantic)),
          'Constructor establishes owned frame references, valid stacks, and known[token] = R(token).')
    host_base = initial(semantic)
    host_initial = replace(host_base, allocated=z3.IntVal(2), saved=z3.IntVal(1),
                           known=z3.Store(host_base.known, 1, True), cache=z3.Store(host_base.cache, 1, semantic[1]))
    check('01b_host_initial_baseline', 'unsat', [], z3.Not(invariant(host_initial, semantic)),
          'A host initial source baseline is a separate immutable token, with a known raw value and no remaining caller writer; it can differ from current input.')

    source_after = commit(state, semantic, z3.BoolVal(True), joined)
    live_after = commit(state, semantic, z3.BoolVal(False), joined)
    check('02_source_commit_induction', 'unsat', [inv], z3.Not(invariant(source_after, semantic)),
          'A source commit allocates a fresh owned token, records its source, and preserves the invariant for joined and separate history groups.')
    check('03_live_commit_induction', 'unsat', [inv], z3.Not(invariant(live_after, semantic)),
          'A live commit allocates a fresh token without a known source and preserves the invariant.')

    display_after = representation(state)
    compatible = semantic[state.allocated] == semantic[state.current]
    check('04_representation_induction', 'unsat', [inv, compatible], z3.Not(invariant(display_after, semantic)),
          'Compatible display/selection/import replacement can copy cached source to its fresh token without changing meaning.')
    materialized = materialize(state, held, exported)
    check('05_materialize_induction', 'unsat', [inv, owned(state, held), exported[held] == semantic[held]],
          z3.Not(invariant(materialized, semantic)),
          'Materializing an owned held token preserves known-source soundness under pure snapshot export.')
    acknowledged = replace(state, saved=submitted)
    check('06_submitted_ack_induction', 'unsat', [inv, owned(state, submitted)],
          z3.Not(invariant(acknowledged, semantic)),
          'An acknowledgement of an owned submitted token changes saved only and preserves the invariant.')
    check('07_undo_induction', 'unsat', [inv, state.past_length > 0], z3.Not(invariant(undo(state), semantic)),
          'Undo transfers owned current and stack tokens while leaving known source unchanged.')
    check('08_redo_induction', 'unsat', [inv, state.future_length > 0], z3.Not(invariant(redo(state), semantic)),
          'Redo transfers owned current and stack tokens while leaving known source unchanged.')

    check('09_display_preserves_future', 'unsat', [inv, compatible],
          z3.Or(display_after.future_length != state.future_length, display_after.future != state.future),
          'Representation-only replacement preserves the future stack exactly.')
    check('10_branch_clears_future', 'unsat', [inv],
          z3.Or(source_after.future_length != 0, live_after.future_length != 0),
          'Both successful source and live content commits clear future, including joined commits.')
    restored = redo(undo(state))
    inverse = z3.And(restored.current == state.current, restored.past_length == state.past_length,
                     restored.future_length == state.future_length,
                     active_equal(restored.past, state.past, state.past_length),
                     active_equal(restored.future, state.future, state.future_length))
    check('11_undo_redo_content_inverse', 'unsat', [inv, state.past_length > 0], z3.Not(inverse),
          'Immediate undo then redo restores current token and active past/future sequences; grouping state is outside this model.')
    known_dirty = z3.And(acknowledged.current != acknowledged.saved,
                         acknowledged.cache[acknowledged.current] != acknowledged.cache[acknowledged.saved])
    check('12_old_ack_preserves_later_content', 'unsat',
          [inv, owned(state, submitted), state.known[state.current], state.known[submitted],
           semantic[state.current] != semantic[submitted]],
          z3.Or(acknowledged.current != state.current, acknowledged.saved != submitted, z3.Not(known_dirty)),
          'Acknowledging an older held frame cannot alter later current content; distinct known sources stay dirty.')
    held_result = z3.If(state.known[held], state.cache[held], exported[held])
    check('13_held_export_independent_of_current', 'unsat',
          [inv, owned(state, held), exported[held] == semantic[held]], held_result != semantic[held],
          'Held-frame materialization yields its own immutable source for every current token under pure export.')

    base = initial(semantic)
    incompatible = representation(base)
    check('14_drop_compatible_attachment', 'sat', [semantic[0] == 0, semantic[1] == 1],
          z3.Not(invariant(incompatible, semantic)),
          'Without attachment compatibility, copying old raw source to a display with different meaning violates known-source soundness.',
          {'old_source': semantic[0], 'new_display_source': semantic[1], 'copied_raw': incompatible.cache[1],
           'current': incompatible.current, 'saved': incompatible.saved})
    two_live = commit(commit(base, semantic, z3.BoolVal(False), z3.BoolVal(False)), semantic, z3.BoolVal(False), z3.BoolVal(False))
    impure = materialize(two_live, z3.IntVal(1), exported)
    check('15_drop_snapshot_pure_export', 'sat',
          [semantic[0] == 0, semantic[1] == 1, semantic[2] == 2, exported[1] == semantic[two_live.current]],
          z3.Not(invariant(impure, semantic)),
          'Without snapshot-pure export, exporting held token 1 from current token 2 stores the wrong source.',
          {'held_source': semantic[1], 'current_source': semantic[two_live.current], 'held_export': exported[1],
           'cached_held': impure.cache[1]})

    final_digest = hashlib.sha256(source_bytes(source_path)).hexdigest()
    report = {'model': 'immutable owned tokens, known source, content history and submitted acknowledgements',
              'z3_version': z3.get_version_string(), 'source_path': str(source_path.resolve()),
              'source_sha256_start': digest, 'source_sha256_end': final_digest,
              'source_normalization': 'UTF-8 with LF line endings',
              'source_unchanged': digest == final_digest, 'mechanical_typescript_proof': False,
              'model_script_sha256': hashlib.sha256(Path(__file__).read_bytes()).hexdigest(),
              'assumptions': ['Owned immutable tokens use a fixed R, the exact complete exported-source string identity, not only rendered meaning.',
                              'Text/source/cache equality is abstracted by integer equality; Markdown conversion is not modeled.',
                              'The exporter reads only the supplied snapshot and returns R(held).',
                              'Representation replacements have the same R as current.',
                              'Saved-frame arguments are immutable tokens. A trusted host initial baseline has no remaining writer; the class does not freeze external frames.',
                              'The host orders acknowledgements; stale-ack rejection is not proved.',
                              'Joined history is an unconstrained Boolean; time, events, composition and selection geometry are not modeled.'],
              'results': results, 'all_expected': all(item['pass'] for item in results) and digest == final_digest}
    if directory:
        (directory / 'results.json').write_text(json.dumps(report, indent=2) + '\n', encoding='utf-8')
    summary = json.dumps({'all_expected': report['all_expected'], 'checks': len(results),
                          'unsat': sum(item['actual'] == 'unsat' for item in results),
                          'sat': sum(item['actual'] == 'sat' for item in results),
                          'satisfiable_proof_preconditions': sum(item['preconditions_actual'] == 'sat' for item in results),
                          'source_unchanged': report['source_unchanged']}, indent=2)
    transcript.append(summary)
    if directory:
        (directory / 'stdout.txt').write_text('\n'.join(transcript) + '\n', encoding='utf-8')
    return report


def main():
    parser = argparse.ArgumentParser(description='Check selected immutable editor session transitions.')
    parser.add_argument('--source', type=Path, default=DEFAULT_SOURCE)
    parser.add_argument('--output', type=Path, help='Save queries and results to this directory')
    args = parser.parse_args()
    report = run(args.source, args.output)
    print(json.dumps(report, indent=2))
    return 0 if report['all_expected'] else 1


if __name__ == '__main__':
    raise SystemExit(main())

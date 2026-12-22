#!/usr/bin/env python3
"""A quality check on the output cannot see an input that never arrived.

Three sources feed a briefing. One of them breaks, in two different ways.
Needs Python 3.8 or newer and nothing else: no packages, no network, no model.
The "model" is a plain function that follows the instruction in the post: if
a source is empty or absent, draw fewer priorities from it.

    python3 missing-inputs.py
"""


class CouldNotLook(Exception):
    """The source was not read. This is not the same as reading nothing."""


def calendar():
    return ["Move the 3pm: it clashes with the review"]


def mail():
    return ["Reply to the auditor: due today"]


def team():
    return ["Unblock the release: two people are waiting"]


def team_fails():
    raise CouldNotLook("ran out of budget")


def team_fails_quietly():
    try:
        return team_fails()
    except CouldNotLook:
        return []  # the bug: "I could not look" becomes "there was nothing"


def gather(sources):
    """Call every source. Return what arrived, and the name of what did not."""
    results, lost = {}, {}
    for name, read in sources.items():
        try:
            results[name] = read()
        except CouldNotLook as why:
            lost[name] = str(why)
    return results, lost


def write(results, lost=None):
    """Stands in for the model. It can only admit a gap it is told about."""
    briefing = {"priorities": [line for lines in results.values() for line in lines]}
    if lost:
        briefing["missing"] = sorted(lost)
    return briefing


def check_shape(briefing):
    """Reads the output and nothing else."""
    priorities = briefing.get("priorities")
    return 1.0 if isinstance(priorities, list) and priorities else 0.0


def check_shape_and_inputs(briefing, lost):
    """Also asks whether the briefing admits every source that was lost."""
    if set(lost) - set(briefing.get("missing", [])):
        return 0.0
    return check_shape(briefing)


def main():
    cases = {
        "all three arrive": team,
        "one fails": team_fails,
        "one fails quietly": team_fails_quietly,
    }
    row = "{:<19}{:>10}{:>12}{:>14}   {}"
    print(row.format("", "shape only", "gap hidden", "gap admitted", "briefing says is missing"))
    for label, team_source in cases.items():
        results, lost = gather({"calendar": calendar, "mail": mail, "team": team_source})
        silent = write(results)  # the writer is not told
        honest = write(results, lost)  # the writer is told
        print(row.format(
            label,
            check_shape(silent),
            check_shape_and_inputs(silent, lost),
            check_shape_and_inputs(honest, lost),
            ", ".join(honest.get("missing", [])) or "nothing",
        ))


if __name__ == "__main__":
    main()

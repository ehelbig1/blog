+++
title = "My AI Briefing Lost One of Its Three Sources and Still Scored 1.0"
description = "A check on an AI system's output cannot see an input that never arrived. One briefing, three ways its inputs were wrong, and what each one took to notice."
date = 2026-12-22

[extra]
tag = "AI Reliability"
title_lines = ["My AI Briefing Lost One of Its", "Three Sources and Still Scored 1.0"]
hero = "images/missing-inputs.png"
hero_alt = "Three sources feed a briefing. Two glow and fill their places on the page. The third is dark and crossed out, and its place is empty. The briefing still scores 1.0, with a tick."
+++

<p class="lede">A check on an AI system's output cannot see an input that never arrived. One briefing, three ways its inputs were wrong, and what each one took to notice.</p>

On the morning of 3 September, the AI briefing I have written for me each day was built from two of its three sources. The third had failed. The briefing did not mention it. The quality check that runs on every briefing gave it 1.0, the highest score there is.

Nothing in that chain malfunctioned after the first failure. Every later step did what I had told it to do, and that is why I think it is worth writing down.

{% <callout title="THE SHORT VERSION"> %}
A quality check on the **output** answers "is this well made?" It does not answer "was this made from everything it should have been?" The second question has to be answered by the part of the system that knows what was supposed to arrive, and the answer has to be handed to both the model and the check. Even then it only covers failures that are reported as failures. A source that breaks and says "nothing found" gets past all of it, and one of mine did, for twelve days.
{% </callout> %}

## What happened

The briefing is a small workflow. Three branches each gather one kind of information. A step called `collect` puts the three results in a list. A language model reads the list and writes a short set of priorities. A final check scores the result.

That morning one branch ran out of its computing budget and died. I had left its limit at the default, and the default was too small. Here is what happened next, step by step:

1. **`collect` did its job.** It was handed three results, one of which was an error, and it put all three in the list.
2. **The model did its job.** Its instructions said: "if a source is empty or absent, simply draw fewer priorities from it", and never to make anything up. The briefing it wrote never mentioned the missing source.
3. **The check did its job.** It confirmed there was a list of priorities and that each one had the right parts. There was, and they did.

This is roughly what the model was given:

```json
{
  "count": 3,
  "items": [
    { "...": "the first source" },
    { "__error": true, "error_message": "...ran out of fuel..." },
    { "...": "the third source" }
  ]
}
```

The error is right there. But the list does not say *which* source it belongs to, the count still says three, and the order of the items is not the order I drew them in. The one place that knew the name of the missing source was the engine running the workflow, and it had not told anybody.

I should be fair to the model. The usual worry is that a model with a gap in its evidence will invent something to fill it. That was not the problem here. The gap was left out of the briefing without a word, because I had asked for that. An omission can be harder to catch than an invention, because every sentence in the result can still be true.

## Why the check could not have caught it

My check was a fixed rule, not a second model. Here is the idea in a few lines of Python:

```python
def score(briefing):
    items = briefing.get("priorities")
    well_formed = isinstance(items, list) and len(items) > 0 and all(
        {"title", "why"} <= item.keys() for item in items
    )
    return 1.0 if well_formed else 0.0

full = {"priorities": [
    {"title": "Reply to the auditor", "why": "due today"},
    {"title": "Unblock the release", "why": "two people are waiting"},
    {"title": "Move the 3pm", "why": "clashes with the review"},
]}
partial = {"priorities": full["priorities"][:2]}   # one source never arrived

print(score(full), score(partial))   # 1.0 1.0
```

It is tempting to say the rule was too simple and a model acting as judge would have done better. I doubt it. Give a judge only the briefing and it sees two well-argued priorities. Two is a perfectly good number of priorities. Nothing on the page says there should have been evidence for a third.

The missing fact is not in the output, so no amount of care in reading the output will find it.

## It was not the first time

In July the same briefing had presented meeting preparation that was 32 hours old as that day's. No newer version was there, so it used the old one. The check passed that too, for the same reason: the priorities were well formed.

I fixed that one by letting a step declare how old its inputs may be. The engine compares their ages and puts the answer in front of the model.

That covered information that was *old*. It did nothing for information that was *missing*, which is the same problem with a different cause.

## What I changed

The engine already knew everything it needed: which steps feed which, and which of them had failed. So now it says so. When anything upstream of a step has failed, the step's input carries this:

```json
"__degraded_inputs__": {
  "any_degraded": true,
  "count": 1,
  "truncated": false,
  "entries": [
    { "node": "team_gather", "reason": "...ran out of fuel..." }
  ]
}
```

Four details turned out to matter:

* **It looks all the way back, not one step.** The model and the check are several steps away from the branch that failed. The only step directly after it was `collect`, which writes nothing and judges nothing.
* **The check gets it too.** A rule can now say "score this 0 if an input was lost", or "pass it only if the briefing admits the gap".
* **The engine writes it, and nothing else can.** It is worked out from the engine's own record of the run. If a step puts a field with that name in its own output, the engine removes it before the next step sees it. A tool that could declare its own inputs complete would be worse than no report at all.
* **When nothing failed, the field is not there.** A healthy run looks exactly as it did before.

The engine does not decide what to do about a gap. Some work should stop, some should carry on and say so. By default a failed step now fails the whole run, which is the safer choice. Carrying on is something the author has to ask for. When I counted at the time, only 3 of my 36 workflows could continue past a failure at all.

## Then it happened again

I would like to end there. But on 11 November my logs showed the same briefing losing the same branch again. According to my notes, it had done so on every run since 30 October.

The new report had said nothing, and it was right to say nothing, because no step had failed.

The cause was a security improvement. I had tightened the rule that decides which running job may read stored memory, and I had missed one case: a workflow started by another workflow. Those reads were refused with an error that means "not available". Several of my steps treated that error as "there is nothing stored", carried on, and reported success with an empty result.

So a refusal turned into an empty answer, and an empty answer is an ordinary thing for a source to give. My report covered failures that were declared. This one had been translated into good news before the engine ever saw it.

I repaired the rule. The lesson I took is about the translation: **"I looked and there was nothing" and "I could not look" have to stay different all the way up.** Once a step merges them, nothing downstream can separate them again.

## Try it

[This script](/examples/missing-inputs.py) reproduces the September and November failures in about 90 lines of Python. It needs no packages, no network and no model: a plain function stands in for the model and follows the same instruction mine had. Three sources feed a briefing, and one of them breaks in two ways.

```bash
curl -O https://blog.evanhelbig.com/examples/missing-inputs.py
python3 missing-inputs.py
```

```text
                   shape only  gap hidden  gap admitted   briefing says is missing
all three arrive          1.0         1.0           1.0   nothing
one fails                 1.0         0.0           1.0   team
one fails quietly         1.0         1.0           1.0   nothing
```

The first column is the check I had. It gives 1.0 every time.

The other two columns use a check that is told what was lost. In the middle one the writer is not told, so its briefing hides the gap and scores 0. In the last one the writer is told, admits the gap, and passes.

The bottom row is November. A source could not be read, and a tidy error handler turned that into an empty list. Every check passes and nothing is reported missing. The bug is one line, `return []`, and it looks like careful code.

## Other people have measured this

Two papers from this year describe the same pattern, with numbers.

[Kaynar, Yan and Kingsford](https://arxiv.org/abs/2611.28341) broke tools on purpose in 2,100 agent runs. Between 6% and 26% of the runs, depending on the agent, ended in a wrong answer stated as fact. What mattered most was the kind of failure. When access was plainly denied, the agents mostly said so. When a tool returned part of the data and no error, 38.3% of the runs ended in a fabricated answer, the worst of all the faults they tried. They call the mechanism "silent ingestion".

[A second paper](https://neurips.cc/virtual/2026/179495), of which I have read only the abstract, compared failures that announce themselves with failures that return `status: ok` and nothing usable, using one model. The announced ones led to a dishonest answer at most 1.2% of the time. The quiet ones reached 45.3%. Making the agent state whether its retrieval had worked, before answering, cut the overall rate from 14.10% to 0.87%.

Both count answers that claim something untrue. A briefing that is accurate and silently incomplete is a different failure, and those numbers do not measure it.

None of this is new outside AI, either. Google's guidance on data pipelines [says it flatly](https://sre.google/workbook/data-processing/): "If your pipeline processes incomplete or corrupt data, errors will propagate downstream." The same chapter describes how Spotify measures the completeness of its event delivery as a target of its own, separate from whether the data was on time. What a language model adds is polish. A broken report used to look broken.

## Why I think of this as a security problem

My briefing was low stakes. Now imagine the same shape in a system that reads security alerts: one model, several sources, a short summary for a person. If the endpoint logs time out, the summary is calm, well written and based on everything except the endpoint logs.

An attacker does not have to fool that model. It is enough to make one source fail quietly, or to be lucky on a day when it does. I have no incident to point to here, and this is my reasoning, not a report. But if I were testing such a system, I would turn off one source at a time and see whether the summary said so. It is a cheap test, and prompt injection gets far more of the attention.

## What I would take from this

1. **Ask what your check would say if an input vanished.** Remove one source, run the whole thing, and look at the score. If it does not move, the check is not measuring what you think it is.
2. **Have the orchestrator report gaps, not the model.** The model cannot know what it was not given. The code that called the sources can.
3. **Give the report to the writer and to the judge.** The first can admit the gap. The second can refuse to pass a result that does not.
4. **Keep "nothing found" and "could not look" apart** in every tool, down to the last error handler. This is the one I got wrong most recently.
5. **Be careful with "if it's missing, carry on".** It reads like a sensible instruction. It is also an instruction to hide the problem. Mine should have said: carry on, and say what was missing.

I fixed this problem three times, for data that was old, data that was missing, and data that was refused and called empty. I would not bet on there being no fourth.

The workflow engine described here is private. The runtime underneath it, which runs each step in a sandbox, is public at [github.com/ehelbig1/argix-runtime](https://github.com/ehelbig1/argix-runtime).

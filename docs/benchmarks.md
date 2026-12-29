# How search was measured

Everything here is about finding: does search bring back the line that holds the answer? No language model answers anything, so these are not the question-answering scores other memory tools publish.

## Data, and what the ranking has seen

| Set | What it is | Learned from | Counted |
|---|---|---|---|
| [LoCoMo](https://github.com/snap-research/locomo) | Ten long conversations between friends | Conversations 1 to 5 | Conversations 6 to 10, 776 questions |
| [LongMemEval-S](https://huggingface.co/datasets/xiaowu0162/longmemeval-cleaned) | Questions over about 50 past sessions | 94 questions | The other 376 |
| [SciFact](https://huggingface.co/datasets/BeIR/scifact) | Claims and 5,183 science abstracts | Part of its training questions | 150 test questions |
| [NFCorpus](https://huggingface.co/datasets/BeIR/nfcorpus) | Health questions and 3,633 abstracts | Nothing | 108 test questions |

During development the counted LoCoMo questions were looked at to choose between models and ideas, so that score may still be a little kind. NFCorpus was only used as a check on text of a different sort.

`tools/fit-weights.mjs` works out what each signal is worth. Lines of conversation and notes or documents get their own weights.

## Results

Share of marked evidence in the top 5, 10 and 20 on the held-out half of LoCoMo:

| | 5 | 10 | 20 |
|---|---|---|---|
| Words only | 64.4% | 70.2% | 76.2% |
| Words, meaning, names and dates | 68.7% | 77.3% | 82.5% |
| The same, then the network | 75.1% | 80.5% | 83.8% |
| *Before: weights set by hand, a 2-layer network* | *62.8%* | *71.5%* | *78.6%* |

On documents (nDCG at 10): SciFact 71.6, before 71.4. NFCorpus 37.4, before 37.0. So the gain is on conversations and notes, and documents did not suffer for it.

## Offering a note, or keeping quiet

195 of the held-out LoCoMo questions were put to their own memory and to a stranger's. The same limit decides whether a hook offers a note.

| | Right memory: note offered | Wrong memory: note offered |
|---|---|---|
| Now | 91.8% | 0.0% |
| Before | 100% | 89.2% |

## Tried and dropped

- **A larger embedding model.** arctic-embed-xs and bge-small found far more than the built-in table when used alone (49% against 36% in the top 5). Once the network reads the candidates with the line before each, they added nothing that could be measured. They would have meant 23 MB more and encoding every memory again.
- **A second search from the best finds,** through their neighbours, words and meaning. No better than having the network read that many more candidates in the first place.
- **Stepping along links** from the best hits, as Hindsight does. 61.8% with it, 62.1% without, on an earlier version.
- **One set of weights for everything.** Weights learned from chats alone made science abstracts worse (68.6 against 71.4). That is why there are two sets.
- **A four-layer network.** A third faster, half a point worse.

## Run it

```
node bench/locomo.mjs
node bench/longmemeval.mjs longmemeval_s_cleaned.json
```

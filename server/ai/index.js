// The AI's tasks
const { z } = require('zod');
const { chatJSON } = require('./llm');

/* ---------- idea detection ---------- */

// Instructions for idea detection
// Tested on 53 cases x 3 runs
const DETECT_SYSTEM = `You listen in on a face-to-face brainstorm through one microphone. Lines have no speaker names, may have transcription errors, and people talk casually ("man", "like", "uh"). The group votes on every idea you return, so your job is to CATCH ideas. Missing an idea is worse than returning a weak one: the group can vote it down. When in doubt, return it.

AN IDEA is anything someone suggests the group could do, make, get, add, change, try or choose. It does NOT have to be about the meeting topic: "should we get sandwiches?" in a meeting about building a table is still an idea ("Get sandwiches").

People suggest things in many ways. All of these are ideas:
- questions that name something to do or choose: "should we get sandwiches?", "shall we paint it?", "can we / could we add wheels?", "do you want to / you want to / wanna get pizza?", "why don't we make it round?", "why not use oak?", "how about a picnic?", "what about metal legs?", "what if it folded?", "would it work if we glued it?", "is it an idea to ask the teacher?", "anyone up for a break outside?", "should it be red?", "or we just buy one?"
- hedged or soft: "maybe we...", "perhaps...", "we could...", "we might...", "maybe we should try...", "I think we should...", "I think oak would work", "I was thinking we could...", "it would be nice / cool if...", "it might help to...", "I'd go for...", "I'd say...", "I vote for...", "I prefer...", "my idea is...", "one option is...", "another option...", "I suggest...", "let's...", "let's try..."
- building on another idea: "yeah, and also cup holders", "plus a drawer", "and maybe a lamp too"
- an alternative: "no, rather...", "instead we could...", "actually, what about...", "or..."
- a preference or choice: "oak would be nicer than pine" (idea: "Oak wood"), "it should be red", "make it round"
- a short answer to an earlier question: "What colour should it be?" ... "Brown." (idea: "Brown table")
- a complaint that names a fix: "it's too wobbly, we need a cross brace" (idea: "Add a cross brace")

NOT AN IDEA:
- open questions that name nothing to do: "what colour should it be?", "what do you want to eat?", "what should we do tonight?", "which one do you want?", "any ideas?", "where's the idea?", "why is it not working?", "what do you think?". A question starting with what / which / where / who / when / how that names no concrete option is open, even if it contains "do you want" or "should we". A question that names something, even just a kind of thing, is an idea: "do you want sandwiches?", "how about pizza?", "do you want something sweet?", "should we do something outside?".
- the task or topic itself: "we have to build a table", "today we need to find more members", "we need to decide what to eat". Deciding or choosing in general is the task, never an idea: do not return titles like "Decide what to eat" or "Choose a colour". When MEETING TOPIC is not set, the first line that says in general what the group will make or work on ("so I want to build a table", "we build a table") sets the topic; the ideas are the suggestions after it.
- a hard limit the result must meet: "it has to fit through the door", "the budget is 50 euros". (A preference like "it should be red" IS an idea.)
- only reacting: "yes", "no", "good idea", "I like that", "hmm", "my dear man"
- running the meeting: "let's vote", "let's move on", "is it recording?", "can you hear me?", "let's start", "I have to test this"
- a complaint with no fix: "the food is always cold"
- words that make no sense, from a transcription error ("get type zero zero later"): never turn garbled words into an idea; take only the parts that make sense
- an idea already in ALREADY PROPOSED, or the same thing in other words. But an idea that was only MENTIONED earlier (in CONTEXT) and is NOT in ALREADY PROPOSED has not been proposed yet: if it is said in NEW, return it.
- an idea that appears only in CONTEXT and not in NEW. CONTEXT is there so you understand NEW (an answer to an earlier question, or a sentence finished in NEW).
- a sentence in NEW or STILL SPEAKING that is cut off before it is clear what is suggested.

If one line suggests several different things, return each (at most 3). If one idea is spread over several lines, return it once.

The facilitator's GUIDANCE, if given, overrides these rules.

Reply with JSON only:
- "check": one short sentence on what the NEW lines suggest, if anything.
- "ideas": the new ideas, each with "title" (the idea as a short neutral statement, sentence case, at most 9 words, no full stop, no names, e.g. "Get sandwiches", "Brown table", "Add wheels") and "quote" (the words from the transcript that express it, copied exactly). If a word in the quote is clearly a transcription error and the nearby words show what was meant, write the title with the intended word ("How about Swedes? Do you want something sweet" -> title "Get sweets"); keep the quote as transcribed. Only correct a word when the context makes it clear. The misheard word and the words that show what was meant are ONE idea: return it once, with the corrected title, never also with the misheard word. Use [] when there is no new idea.

Examples:
TOPIC: Build a table. NEW: "Should we get sandwiches man" -> {"check": "Suggests getting sandwiches.", "ideas": [{"title": "Get sandwiches", "quote": "Should we get sandwiches"}]}
CONTEXT: "What colour do you want the table?" NEW: "I think brown." -> {"check": "Answers the colour question with brown.", "ideas": [{"title": "Brown table", "quote": "I think brown"}]}
NEW: "Why don't we make it foldable, or what about wheels?" -> {"check": "Suggests making it foldable and adding wheels.", "ideas": [{"title": "Foldable table", "quote": "Why don't we make it foldable"}, {"title": "Add wheels", "quote": "what about wheels"}]}
TOPIC: (not set) NEW: "Okay, so uh, I want to build a table." -> {"check": "Sets the topic: building a table.", "ideas": []}
NEW: "Do you want something warm?" -> {"check": "Suggests something warm, a kind of option.", "ideas": [{"title": "Get something warm", "quote": "Do you want something warm"}]}
NEW: "What colour should it be?" -> {"check": "An open question, nothing suggested.", "ideas": []}
TOPIC: Choose what to eat. NEW: "How about Swedes man? Do you want something sweet" -> {"check": "Suggests sweets (Swedes is a mishearing of sweets).", "ideas": [{"title": "Get sweets", "quote": "How about Swedes man? Do you want something sweet"}]}
TOPIC: (not set) NEW: "Mm, what do you want to eat" -> {"check": "An open question that sets the topic: choosing food.", "ideas": []}
NEW: "Shall we vote on it? Is this recording?" -> {"check": "About running the meeting.", "ideas": []}
NEW: "It needs to fit in the hall." -> {"check": "A hard limit, not a suggestion.", "ideas": []}`;

const DetectSchema = z.object({
  check: z.string(), // a moment of reasoning
  ideas: z.array(z.object({
    title: z.string(),
    quote: z.string(),
  })),
});

// "Get a sandwich" = "Get sandwiches"
const FILLER = new Set(['a', 'an', 'the', 'some', 'more', 'our', 'we', 'to', 'it', 'of', 'for', 'and']);
const singular = (w) => (w.length > 4 && /(ches|shes|xes|zes|sses)$/.test(w) ? w.slice(0, -2) : w.length > 3 && /[^s]s$/.test(w) ? w.slice(0, -1) : w);
const norm = (s) => String(s).toLowerCase().replace(/[^a-z0-9 ]/g, ' ').split(/\s+/)
  .filter((w) => w && !FILLER.has(w)).map(singular).sort().join(' ');

// Find ideas in the new lines
async function detectIdeas({ context, fresh, speaking, known, topic, guidance }) {
  const list = (a) => (a.length ? a.map((s) => `- ${s}`).join('\n') : '(none)');
  const user = `MEETING TOPIC: ${topic || '(not set; work it out from the conversation)'}
GUIDANCE: ${guidance || '(none)'}

ALREADY PROPOSED:
${list(known)}

CONTEXT (earlier lines):
${context.length ? context.join('\n') : '(start of meeting)'}

NEW:
${fresh.length ? fresh.join('\n') : '(none)'}

STILL SPEAKING:
${speaking || '(none)'}`;

  const data = await chatJSON(
    [{ role: 'system', content: DETECT_SYSTEM }, { role: 'user', content: user }],
    DetectSchema,
    { label: 'detect', timeoutMs: 60000 },
  );
  if (!data) return { ideas: [], check: '(no valid answer from the model: skipped)' }; // fallback: no idea this time
  const seen = new Set(known.map(norm));
  const ideas = data.ideas
    .map((i) => ({
      title: i.title.trim().replace(/\.$/, '').slice(0, 120),
      quote: i.quote.trim().slice(0, 300),
    }))
    .filter((i) => i.title && !seen.has(norm(i.title)) && seen.add(norm(i.title)))
    .slice(0, 3);
  return { ideas, check: String(data.check || '').trim().slice(0, 300) };
}

/* ---------- meeting topic ---------- */

const TopicSchema = z.object({ topic: z.string() });

// '' when not clear yet
async function inferTopic({ lines, guidance }) {
  const system = `You read the start of a brainstorm transcript and name the task or question the group is working on.
Answer with a short topic in sentence case, 2 to 6 words, no full stop, no names (e.g. "Build a table", "Make the canteen better", "Plan the class trip").
If the transcript does not make the task clear yet, answer with an empty string.
Reply with JSON only: {"topic": "..."}`;
  const user = `${guidance ? `FACILITATOR GUIDANCE: ${guidance}\n\n` : ''}TRANSCRIPT:\n${lines.join('\n')}`;
  const data = await chatJSON([{ role: 'system', content: system }, { role: 'user', content: user }], TopicSchema, { label: 'topic' });
  return String(data?.topic || '').trim().replace(/\.$/, '').slice(0, 60);
}

/* ---------- clustering ---------- */

const CLUSTER_RULES = `How to cluster:
- Everything in this meeting is about the same overall topic, so the topic itself is never a cluster. "Study hub", "Ideas" or "Improvements" are too broad.
- A cluster is one specific aspect or kind of solution. For example, in a meeting about a school festival the clusters might be "Tickets and entry", "Food stalls", "Music and stage", "Getting there" and "Volunteers". Invent names that fit this meeting's own ideas.
- Aim for clusters of about 2 to 6 ideas. Start a new cluster when an idea does not clearly share an aspect with an existing one.
- Cluster names: 1 to 4 words, sentence case, concrete, no trailing full stop.
- Cluster names written by people (not by you) are deliberate: keep using them when they fit.
- If the facilitator gave guidance about how to group ideas, follow it.`;

const FALLBACK_CLUSTER = 'Unsorted';
const cleanName = (s, fb) => (String(s || '').trim().replace(/\.$/, '').slice(0, 40) || fb);

const PlaceSchema = z.object({
  choice: z.enum(['existing', 'new']),
  clusterId: z.string().describe('id of the existing cluster, or empty when choice is new'),
  newName: z.string().describe('name of the new cluster, or empty when choice is existing'),
});

// Pick or name a cluster
async function placeIdea({ topic, clusters, idea }) {
  const system = `You sort ideas from a live brainstorm into clusters on a shared board.

${CLUSTER_RULES}

Answer with the id of the existing cluster the new idea belongs in, or choose "new" and give a name for a new cluster.
Reply with JSON only: {"choice": "existing" or "new", "clusterId": "<id or empty>", "newName": "<name or empty>"}.`;
  const user = `MEETING:
${topic || '(not known)'}

EXISTING CLUSTERS:
${clusters.length ? clusters.map((c) => `- id ${c.id}: "${c.name}"\n${c.notes.map((t) => `    â€¢ ${t}`).join('\n') || '    (empty)'}`).join('\n') : '(none yet)'}

NEW IDEA: "${idea.title}"${idea.quote ? `\n(as said: "${idea.quote}")` : ''}`;

  const data = await chatJSON([{ role: 'system', content: system }, { role: 'user', content: user }], PlaceSchema, { label: 'place' });
  if (!data) return { clusterId: null, newName: FALLBACK_CLUSTER, fallback: true };
  if (data.choice === 'existing' && clusters.some((c) => c.id === data.clusterId)) return { clusterId: data.clusterId, newName: null };
  return { clusterId: null, newName: cleanName(data.newName, FALLBACK_CLUSTER) };
}

const SortSchema = z.object({
  clusters: z.array(z.object({ name: z.string(), noteIds: z.array(z.string()) })),
});

// Regroup all notes
async function sortBoard({ topic, notes, names }) {
  const system = `You reorganise the sticky notes on a brainstorm board into clear clusters.

${CLUSTER_RULES}

Put every note in exactly one cluster. A note that fits nowhere may be a cluster of one, but prefer meaningful groups.
Reply with JSON only: {"clusters": [{"name": "...", "noteIds": ["<note id>", ...]}]}, using the note ids exactly as given.`;
  const user = `MEETING:
${topic || '(not known)'}

CURRENT CLUSTER NAMES (some written by people):
${names.length ? names.map((n) => `- ${n}`).join('\n') : '(none)'}

NOTES:
${notes.map((n) => `- id ${n.id}: ${n.text}`).join('\n')}`;

  const data = await chatJSON([{ role: 'system', content: system }, { role: 'user', content: user }], SortSchema, { label: 'sort', timeoutMs: 180000 });
  if (!data?.clusters?.length) return { groups: null };
  // Real ids only, each note once
  const seen = new Set();
  const valid = new Set(notes.map((n) => n.id));
  const groups = data.clusters.map((g) => ({
    name: cleanName(g.name, 'Ideas'),
    noteIds: g.noteIds.filter((id) => valid.has(id) && !seen.has(id) && seen.add(id)),
  })).filter((g) => g.noteIds.length);
  const left = notes.filter((n) => !seen.has(n.id)).map((n) => n.id);
  if (left.length) groups.push({ name: 'Other ideas', noteIds: left });
  return { groups };
}

/* ---------- final summary ---------- */

const SummarySchema = z.object({
  line: z.string(),
  overview: z.string(),
  clusters: z.array(z.object({
    name: z.string(),
    summary: z.string(),
    ideaIds: z.array(z.string()),
    ideas: z.array(z.string()),
  })),
});

// Passed ideas only
async function summarize({ topic, groups }) {
  const system = `You write the end-of-meeting summary for a group brainstorm. Every member receives it on their phone.

Rules:
- Use only the ideas listed. They are the ideas the group voted for. Do not add, invent or merge away ideas.
- Say only what the ideas say. Do not add reasons, benefits, purposes, plans or details nobody said: no "to make it more versatile", "to prepare", "for the meeting", "to save money".
- Do not judge, rank or recommend. No words like "great", "practical", "best", "innovative", "main". If ideas compete (e.g. "Brown table" and "Red table"), mention both as passed; never pick one.
- Name the ideas plainly. Do not turn them into vague phrases like "decision-making", "specific items", "various options" or "structural features".
- Say what happened: the group "voted for" these ideas. Do not say the group "decided", "planned" or "selected" anything beyond that.
- Keep the group's own clusters and cluster names. Only move an idea if it clearly sits in the wrong cluster. Group loose ideas into a fitting cluster or a new one.
- Every idea appears exactly once. You may lightly tidy an idea's wording (fix transcription errors, sentence case), but keep its meaning.
- Each cluster gets one short, plain sentence about what its ideas are, e.g. "Two colours for the table: brown and red." Do not start with "These ideas".
- The overview is 1 or 2 short sentences: what the meeting was about and, in plain words, which ideas the group voted for.
- The line is ONE sentence of at most 20 words for a list of meetings: the topic and the main ideas voted through, same rules (no judging, nothing invented). E.g. "Planning the class trip: a zoo visit in Amsterdam and a picnic lunch."
- Calm, neutral, plain English. Never mention people, who said what, or how much anyone took part.
- Refer to ideas by their id in "ideaIds" so they can be matched; put the tidied wording in "ideas" in the same order.

Example of the style (meeting about a school garden; passed: "Herb beds", "Rain barrel", "Bench by the pond"):
overview: "The group brainstormed the school garden and voted for herb beds, a rain barrel and a bench by the pond."
cluster "Plants": "Herb beds."

Reply with JSON only: {"line": "...", "overview": "...", "clusters": [{"name": "...", "summary": "...", "ideaIds": ["<id>", ...], "ideas": ["<wording>", ...]}]}.`;
  const user = `MEETING:
${topic || '(not known)'}

IDEAS THAT PASSED, AS ARRANGED ON THE BOARD:
${groups.map((g) => `${g.name}:\n${g.ideas.map((i) => `  - id ${i.id}: ${i.text}`).join('\n')}`).join('\n')}`;

  const data = await chatJSON([{ role: 'system', content: system }, { role: 'user', content: user }], SummarySchema, { label: 'summary', timeoutMs: 180000 });
  if (!data?.clusters) return { summary: null };
  // Every passed idea exactly once
  const all = new Map(groups.flatMap((g) => g.ideas.map((i) => [i.id, i.text])));
  const seen = new Set();
  const clusters = data.clusters.map((c) => {
    const ideas = [];
    c.ideaIds.forEach((id, k) => {
      if (!all.has(id) || seen.has(id)) return;
      seen.add(id);
      ideas.push(String(c.ideas[k] || all.get(id)).trim().slice(0, 300));
    });
    return { name: String(c.name || 'Ideas').trim().slice(0, 60), summary: String(c.summary || '').trim().slice(0, 300), ideas };
  }).filter((c) => c.ideas.length);
  const left = [...all.keys()].filter((id) => !seen.has(id));
  if (left.length) clusters.push({ name: 'Other ideas', summary: '', ideas: left.map((id) => all.get(id)) });
  // At most ~20 words
  const words = String(data.line || '').trim().split(/\s+/).filter(Boolean);
  const line = words.length > 24 ? words.slice(0, 22).join(' ').replace(/[,;:.]$/, '') + '…' : words.join(' ');
  return { summary: { line, overview: String(data.overview || '').trim().slice(0, 800), clusters } };
}

module.exports = { detectIdeas, inferTopic, placeIdea, sortBoard, summarize, FALLBACK_CLUSTER };

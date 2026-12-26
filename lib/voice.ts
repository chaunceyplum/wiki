// How posts should sound, wherever they're written: the Draft post button, or Claude through the connector.
export const VOICE = `- It should read like the author said it out loud to a smart friend: direct, confident, a little dry, with an opinion. Use contractions. Mix short sentences with longer ones that have some rhythm.
- Be properly technical. Name the actual mechanism, tool, pattern or error, and explain it in a few plain words so nobody is lost.
- Make the reader feel something. Find the real stakes in the notes: what was riding on it, what was frustrating, the moment it clicked, what it changed for people. Show it through a concrete detail instead of naming the emotion.
- Current, natural phrasing is good. Don't stack slang, force it, or use anything that will be dated in a year. If a line sounds like someone doing an impression, rewrite it.`;

/** What every post has to do, wherever it's written. The blog exists to show how an AI and martech architect solves problems. */
export const PROBLEM_FIRST = `The reader is a marketing technology leader, architect or senior engineer deciding whether the author can solve a problem like theirs. The author is building a name as an AI solutions architect for martech. The post earns that by showing how they think, never by saying it. A tour of a system is not a post: if the draft could be titled "how X works", find the problem X was built to solve and write about that.

Cover these, in whatever order reads best:
- The problem: what a marketing or data team was trying to do, what stopped them, and what it costs to leave it alone. Someone who has never seen the project should get it from the opening.
- The context: what was already in place, the constraints, and any term or product a marketer may not know, explained in a few plain words the first time it appears.
- Why the obvious fix falls short: the options that were weighed and what ruled each one out.
- The solution: the decision, then how it works, in enough detail that a peer could judge it. Include only the parts of the system that help solve the problem.
- The result and what's left: what changed, how it was checked, what it doesn't solve and what it cost. Say plainly if it was a proof of concept or a design that hasn't been built.
- What to take away: how a reader can tell they have this problem, and what to do first.

Where AI is part of it, say which decisions it makes, which stay with code or a person, and why. Where it isn't, don't bring it up.`;

/** The author's own description of themselves, kept in settings because it's personal and this repo may not be. */
export const authorVoice = () => process.env.BLOG_VOICE?.trim() ?? "";

// How posts should sound, wherever they're written: the Draft post button, or Claude through the connector.
export const VOICE = `- It should read like the author said it out loud to a smart friend: direct, confident, a little dry, with an opinion. Use contractions. Mix short sentences with longer ones that have some rhythm.
- Be properly technical. Name the actual mechanism, tool, pattern or error, and explain it in a few plain words so nobody is lost.
- Make the reader feel something. Find the real stakes in the notes: what was riding on it, what was frustrating, the moment it clicked, what it changed for people. Show it through a concrete detail instead of naming the emotion.
- Current, natural phrasing is good. Don't stack slang, force it, or use anything that will be dated in a year. If a line sounds like someone doing an impression, rewrite it.`;

// Written for reach, from research on LinkedIn posts about marketing technology and AI (December 2026). Large studies of
// posts found these go with more engagement. They're patterns, not guarantees.
export const REACH = `- Open on a specific moment, or on something the author admits getting wrong, with one concrete detail in it: a time, a number, a tool, what someone said. A plain claim about the reader's own job also works. Not a question, an announcement, a bare statistic or a scene-setter.
- Keep the first line under 40 characters if it still says something, and make it a complete thought. The result or payoff comes in the second or third line.
- The moment has to be in the source. If it isn't, open with the strongest true claim and ask for the moment: [TODO: what was happening when you spotted this?]. Never make one up.
- Choose the angle most people in marketing would recognise from their own work, such as what this changes about a role, a team or a habit, and say where it doesn't hold.
- Don't claim AI replaces people or teams, and don't sell outrage. Those posts get mocked.
- Cut anything that reads as generated: "Here's why" and similar set-up lines, "it's not X, it's Y", neat three-part lists, lines of arrows, and advice anyone could have written.
- Never ask for likes, reposts, follows, or a comment in exchange for something.`;

/** The author's own description of themselves, kept in settings because it's personal and this repo may not be. */
export const authorVoice = () => process.env.BLOG_VOICE?.trim() ?? "";

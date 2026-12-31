// How posts should sound, wherever they're written: the Draft post button, or Claude through the connector.
export const VOICE = `- It should read like the author said it out loud to a smart friend: direct, confident, a little dry, with an opinion. Use contractions. Mix short sentences with longer ones that have some rhythm.
- Be properly technical. Name the actual mechanism, tool, pattern or error, and explain it in a few plain words so nobody is lost.
- Make the reader feel something. Find the real stakes in the notes: what was riding on it, what was frustrating, the moment it clicked, what it changed for people. Show it through a concrete detail instead of naming the emotion. If the notes don't have one, leave it out.
- Current, natural phrasing is good. Don't stack slang, force it, or use anything that will be dated in a year. If a line sounds like someone doing an impression, rewrite it.`;

/** The author's own description of themselves, kept in settings because it's personal and this repo may not be. */
export const authorVoice = () => process.env.BLOG_VOICE?.trim() ?? "";

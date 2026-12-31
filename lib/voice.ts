// What a post is, wherever it's written: the Draft post button, or Claude through the connector. Kept to 8 sentences on
// purpose. Longer versions made posts worse, so change a sentence instead of adding one.
export const BRIEF = `Write a blog post about one marketing technology problem and the solution we chose. Start with the problem: what the marketing team was trying to do, what got in the way, and why it mattered. Give enough background that someone who has never seen the project can follow, and explain technical terms in plain words. Then explain the solution and how it works, leaving out anything that doesn't help solve that problem. Spend real time on why we picked it: what else we considered, what ruled those options out, and what our choice cost us. Be honest about what it doesn't fix. Write in first person, like you're explaining it to a smart colleague. Aim for 600 to 900 words, with an opening that makes sense on its own and headings specific to this post.`;

/** The author's own description of themselves, kept in settings because it's personal and this repo may not be. */
export const authorVoice = () => process.env.BLOG_VOICE?.trim() ?? "";

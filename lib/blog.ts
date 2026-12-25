export const blogTitle = () => process.env.BLOG_TITLE || "Blog";
/** Public address of the blog, e.g. https://chaunceyplummer.com/blog. Used for canonical links and RSS. */
export const blogUrl = () => (process.env.BLOG_URL || "http://localhost:3000/blog").replace(/\/+$/, "");
export const postDate = (d: Date | string) =>
  new Date(d).toLocaleDateString("en-US", { dateStyle: "long", timeZone: "America/New_York" });

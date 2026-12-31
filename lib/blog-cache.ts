import "server-only";
import { cache } from "react";
import { getPosts } from "./server";

/** Shared by a post's metadata and its page, so one render reads the post once. */
export const getPublishedPost = cache((slug: string) => getPosts().publishedBySlug(slug));
export const getPublishedSlugs = cache(() => getPosts().publishedSlugs());

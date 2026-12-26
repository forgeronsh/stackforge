// What the company tells everyone, newest first.
import { Delete02Icon, ThumbsUpIcon } from "@forgeron/icons";
import { Avatar } from "@stackforge/ui/avatar";
import { Button } from "@stackforge/ui/button";
import { Icon } from "@stackforge/ui/icon";
import { IconButton } from "@stackforge/ui/identity";
import { useState } from "react";
import { dayOf } from "../../../shared/days.ts";
import { Group } from "../../../shared/ui/parts.tsx";
import { useApp, useData, useRun } from "../../../shared/ui/store.tsx";
import { day } from "../../../shared/ui/words.ts";
import type { likePost } from "../actions/like-post.action.ts";
import type { removePost } from "../actions/remove-post.action.ts";
import type { listNews } from "../queries/list-news.query.ts";
import { PostDialog } from "./post-dialog.tsx";

export function NewsGroup() {
  const app = useApp();
  const posts = useData<typeof listNews>("news.list", {}).data;
  const like = useRun<typeof likePost>("news.like");
  const remove = useRun<typeof removePost>("news.remove");
  const [writing, setWriting] = useState(false);
  if (!posts || (posts.length === 0 && !app.hr)) return null;
  return (
    <Group
      title="News"
      end={
        app.hr ? (
          <Button size="sm" variant="ghost" onClick={() => setWriting(true)}>
            Tell everyone
          </Button>
        ) : null
      }
    >
      {posts.length === 0 ? <p className="pp-quiet">What you publish shows here.</p> : null}
      {posts.map((post) => {
        const author = app.list.find((p) => p.memberId === post.authorId)?.name ?? "HR";
        return (
          <article className="pp-post" key={post.id}>
            <Avatar name={author} size={28} />
            <div>
              <h3>{post.title}</h3>
              <p>{post.text}</p>
              <footer>
                <span>
                  {author}, {day(dayOf(new Date(post.at)), app.today)}
                </span>
                <Button
                  variant="ghost"
                  size="sm"
                  aria-pressed={post.liked}
                  aria-label={`Like, ${post.likes}`}
                  onClick={() => like.run({ id: post.id, liked: !post.liked })}
                >
                  <Icon icon={ThumbsUpIcon} size={12} variant="mono" />
                  {post.likes}
                </Button>
                {app.hr ? (
                  <IconButton
                    icon={Delete02Icon}
                    size="sm"
                    label={`Remove “${post.title}” for good`}
                    disabled={remove.pending}
                    onClick={() =>
                      remove.run({ id: post.id }, () => app.say("Removed", post.title))
                    }
                  />
                ) : null}
              </footer>
            </div>
          </article>
        );
      })}
      {writing ? <PostDialog onClose={() => setWriting(false)} /> : null}
    </Group>
  );
}

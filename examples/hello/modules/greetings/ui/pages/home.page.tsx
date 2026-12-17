// The first page of the app, at /. It reaches data only through the app's query and action:
// their types come from the declarations, imported as types (nothing of the server's code ends
// up in the browser).
import { page } from "@stackforge/sdk";
import "./home.css";
import { useAction, useQuery } from "@stackforge/sdk/pages";
import { useState, type FormEvent } from "react";

import type { sayHello } from "../../actions/say-hello.action.ts";
import type { listGreetings } from "../../queries/list-greetings.query.ts";

function Home() {
  const [name, setName] = useState("");
  const greetings = useQuery<typeof listGreetings>("greetings.list", { limit: 10 });
  const say = useAction<typeof sayHello>("greetings.sayHello");

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    await say.run({ name }).then(
      () => setName(""),
      () => {},
    );
  };

  return (
    <main className="hello">
      <h1>Hello</h1>
      <form onSubmit={submit}>
        <input
          aria-label="Name"
          placeholder="Who should we greet?"
          value={name}
          onChange={(event) => setName(event.target.value)}
        />
        <button type="submit" disabled={say.pending || name.trim() === ""}>
          Say hello
        </button>
      </form>
      {say.error ? <p role="alert">{say.error.message}</p> : null}
      <ul>
        {greetings.data?.map((greeting) => (
          <li key={greeting.id}>
            {greeting.message}{" "}
            <time dateTime={greeting.saidAt}>{greeting.saidAt.slice(0, 10)}</time>
          </li>
        ))}
      </ul>
      {greetings.data?.length === 0 ? <p>Nobody was greeted yet.</p> : null}
    </main>
  );
}

export const home = page({ name: "home", path: "/", title: "Greetings", access: "read" }, Home);

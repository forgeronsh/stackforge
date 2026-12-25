/**
 * An Organization's mail server for the tests: it takes an account, encrypts after STARTTLS with
 * a certificate of its own, and keeps what it is given.
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer, type AddressInfo, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TLSSocket } from "node:tls";

export interface MailServer {
  port: number;
  /** What to trust to reach it at `localhost`. */
  certificate: string;
  /** Whether it offers STARTTLS. */
  encrypts: boolean;
  mails: { from: string; to: string[]; raw: string }[];
  /** The commands that came unencrypted. */
  clear: string[];
  close(): Promise<void>;
}

/** Made for each run: a key in the repository would be a secret to every scanner. */
function identity(): { key: string; cert: string } {
  const dir = mkdtempSync(join(tmpdir(), "sf-mail-"));
  const [key, cert] = [join(dir, "key.pem"), join(dir, "cert.pem")];
  execFileSync(
    "openssl",
    [
      ...["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "2", "-subj", "/CN=localhost"],
      ...["-addext", "subjectAltName=DNS:localhost", "-keyout", key, "-out", cert],
    ],
    { stdio: "ignore" },
  );
  const made = { key: readFileSync(key, "utf8"), cert: readFileSync(cert, "utf8") };
  rmSync(dir, { recursive: true });
  return made;
}

/** The account `apps@acme.test`, password `right`, that may write from `help@acme.test`. */
export async function startMailServer(): Promise<MailServer> {
  const { key, cert } = identity();
  const plain = Buffer.from("\0apps@acme.test\0right").toString("base64");

  const talk = (socket: Socket, encrypted: boolean): void => {
    let kept = "";
    let content: string | null = null;
    let mail = { from: "", to: [] as string[], raw: "" };
    const say = (text: string) => socket.write(`${text}\r\n`);

    const command = (said: string): void => {
      if (!encrypted) server.clear.push(said);
      const [verb = ""] = said.toUpperCase().split(/[ :]/);
      const address = /<([^>]*)>/.exec(said)?.[1] ?? "";
      if (verb === "EHLO")
        say(
          encrypted
            ? "250-localhost\r\n250-AUTH PLAIN LOGIN\r\n250 8BITMIME"
            : server.encrypts
              ? "250-localhost\r\n250 STARTTLS"
              : "250 localhost",
        );
      else if (verb === "STARTTLS") {
        socket.removeAllListeners("data");
        socket.write("220 Go ahead\r\n", () =>
          talk(new TLSSocket(socket, { isServer: true, key, cert }), true),
        );
      } else if (verb === "AUTH")
        say(said === `AUTH PLAIN ${plain}` ? "235 Welcome" : "535 5.7.8 Wrong password");
      else if (verb === "MAIL") {
        mail = { from: address, to: [], raw: "" };
        say(address === "help@acme.test" ? "250 OK" : "550 5.7.60 Not your address");
      } else if (verb === "RCPT") {
        if (address.startsWith("gone@")) return void say("550 5.1.1 No such user");
        mail.to.push(address);
        say("250 OK");
      } else if (verb === "DATA") {
        content = "";
        say("354 Go on");
      } else if (verb === "QUIT") socket.end("221 Bye\r\n");
      else say("500 What?");
    };

    socket.on("error", () => undefined);
    socket.on("data", (bytes: Buffer) => {
      kept += bytes.toString("latin1");
      for (let end = kept.indexOf("\r\n"); end !== -1; end = kept.indexOf("\r\n")) {
        const said = kept.slice(0, end);
        kept = kept.slice(end + 2);
        if (content === null) command(said);
        else if (said === ".") {
          server.mails.push({ ...mail, raw: content });
          content = null;
          say("250 Kept");
        } else content += `${said.replace(/^\./, "")}\r\n`;
      }
    });
    if (!encrypted) say("220 localhost");
  };

  const listener = createServer((socket) => talk(socket, false));
  const server: MailServer = {
    port: 0,
    certificate: cert,
    encrypts: true,
    mails: [],
    clear: [],
    close: () => new Promise((resolve) => listener.close(() => resolve())),
  };
  await new Promise<void>((resolve) => listener.listen(0, "127.0.0.1", resolve));
  server.port = (listener.address() as AddressInfo).port;
  return server;
}

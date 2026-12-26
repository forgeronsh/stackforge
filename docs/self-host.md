# Host your apps on your own server

One Linux server runs the apps of your Organization, with their members, their data and their
certificates. An Organization may have several servers: each has its own identity and its own data.

## What you need

- Linux with kernel 6.7 or later (Debian 13, Ubuntu 24.04, RHEL 10): each app is confined to its
  own files.
- A domain whose names all point to the server: `*.apps.example.com`.
- Ports 80 and 443 open, or a reverse proxy in front.
- A mail provider (SMTP): members sign in with a code they get by mail.

## Install it with systemd

Put `stackforge` and [Bun](https://bun.sh) in `/usr/local/bin`, then:

```bash
sudo useradd --system --home-dir /var/lib/stackforge --shell /usr/sbin/nologin stackforge
sudo install -d -o stackforge -g stackforge -m 0700 /etc/stackforge /var/lib/stackforge
sudo -u stackforge stackforge host init \
  --org acme --name "Acme" --domain apps.example.com --admin you@example.com \
  --smtp smtp.example.com --smtp-user apps@example.com
sudoedit /etc/stackforge/smtp.password    # the mail provider's password
sudo cp self-host/stackforge.service /etc/systemd/system/
sudo systemctl enable --now stackforge
```

`host init` shows a **recovery key**. It opens the backups: keep it in your password manager, away
from the server.

Every other command runs as the server's account: `sudo -u stackforge stackforge host …`.

## Or in a container

```bash
docker build -f self-host/Dockerfile -t stackforge <the folder of the stackforge binary>
docker run --rm -v stackforge-etc:/etc/stackforge -v stackforge-data:/var/lib/stackforge \
  stackforge init --org acme --name "Acme" --domain apps.example.com --admin you@example.com
docker run -d --name stackforge --restart unless-stopped -p 80:80 -p 443:443 \
  -v stackforge-etc:/etc/stackforge -v stackforge-data:/var/lib/stackforge stackforge
docker exec stackforge stackforge host status
```

Keep both volumes: the data in one, the server's file and its recovery key in the other.

## Install an app

```bash
stackforge build                                       # in the app's folder: writes a .sfb
stackforge host install app.sfb                        # on the server; the same for an update
stackforge host rollback notes 1.4.0                   # back to a version the server keeps
stackforge host remove notes                           # its data waits 30 days, then is erased
stackforge host put-back notes                         # until then, back with its data
```

The server seals the app with your Organization's key. A version that asks for more access than
the one before waits: `stackforge host approve notes`, or `decline`. A migration that destroys data
is refused until you name it (`--confirm-migrations`).

To keep the keys off the server, make them elsewhere (`stackforge trust init-root --org acme --out
keys`), give the server only the root (`host init --root keys/root.json`), and seal each app on
that machine (`stackforge trust seal app.sfb --org acme --keys keys`).

## Apps sealed by Forgeron

Your server trusts your Organization's key alone. To run apps that Forgeron seals too, give it
Forgeron's public keys when you make it:

```bash
curl -o forgeron.json https://console.forgeron.sh/v1/trust-root
stackforge host init … --with forgeron.json
```

The server then reads what Forgeron revoked every fifteen minutes. A revoked version keeps running,
the admins get a mail, `host status` shows it, and it can no longer be installed. A version that is
dangerous as it is (malware, a stolen key, a flaw in use) is paused instead: see below. With no way out to
the Internet, write `revocations = ""` under `[trust]` and bring the list yourself:

```bash
curl -o revocations.json https://console.forgeron.sh/v1/revocations
stackforge host revocations revocations.json
```

## Pausing an app

A paused app keeps its data and runs nothing: its pages, API, jobs, workflows, webhooks and mails
stop. Its people read why. What it missed on a schedule is not made up; its queued work goes on
when it runs again.

```bash
stackforge host pause notes --message "Back on Monday"
stackforge host resume notes
```

When Forgeron paused it, installing another version starts it again at once. Until then,
`host resume notes --message "why"` runs the stopped version for 72 hours, unless it is malware.
The mails the stopped version wrote wait for you: `stackforge host held-mails notes`, then `send` or
`drop`. The hub, Administration and the apps only your own key sealed are never paused by Forgeron.

## The people

The first admin signs in at any app's address with the address given to `host init`.
`stackforge host invite jules@example.com` invites someone, and shows the link too, for the day
mail does not work.

## Mail for the apps

An app can receive mail: a helpdesk opens a ticket for each one. Give the apps a name of their own,
never the domain your people have their mail at, and add to `host.toml`:

```toml
[mail.receive]
domain = "in.apps.example.com"
```

Then:

1. In your DNS, give `in.apps.example.com` an `MX` record that names this server:
   `10 mail.apps.example.com`.
2. Port 25 is open from the outside. In a container, publish it too: `-p 25:25`.
3. Restart the server.

The box `support` of the app `helpdesk` is then `support.helpdesk@in.apps.example.com`. To receive at
an address people know, have your mail server forward it: `support@example.com` to that one.

The server takes mail for the boxes of its apps and relays nothing. It checks who writes (SPF, DKIM,
DMARC), and tells the sender's server when a mail is refused. `stackforge mail list helpdesk --state
/var/lib/stackforge` shows what came and what left. The apps still send from the address of your
mail provider: an answer to it comes back to the box.

## Notifications and mails

When an app tells someone the same thing by a notification and by mail, the mail leaves only if the
notification is still unread after 5 minutes. Each person can choose otherwise, and you can decide for
everyone:

```sh
stackforge mail notices now --app billing --message payment.late --state /var/lib/stackforge
stackforge mail notices never --app news --state /var/lib/stackforge
stackforge mail notices default --app news --state /var/lib/stackforge
```

`now` sends these mails at once, `never` keeps them from leaving, `wait` holds everyone to the 5 minutes,
and `default` lets each person choose again. Without a word, the command shows what you decided.

## Notifications on a device

A person adds the browser they are in once, at `https://sign-in.<your domain>/_sf/push`, and it then
shows the notifications of every app they may open. On an iPhone, they add that page to the home
screen first. Signing out of the browser stops them.

There is nothing to set up and no account to open. The server writes to the service of each browser,
so it must reach `fcm.googleapis.com`, `*.push.services.mozilla.com`, `*.notify.windows.com` and
`*.push.apple.com` on port 443. These services carry the message encrypted: only the browser reads it.
A notification seen in the app within a minute is not shown again on the devices, unless the app
marks it urgent. After a restore, people add their browsers again.

## Chat channels of the apps

An app can post in Slack or Teams. It names a channel in its own words (`sales`), and you connect that
name to a real channel. In Slack, add an incoming webhook to the channel. In Teams, add the workflow
"Send webhook alerts to a channel". Then give the address you get to the server:

```sh
printf %s "$ADDRESS" | stackforge chat connect sales --app billing --state /var/lib/stackforge
stackforge chat test sales --app billing --state /var/lib/stackforge
```

The address is sealed in the Vault: anyone who has it can post in the channel. `stackforge chat list`
shows the channels of an app, those it asks for that nobody connected, and what became of its
messages. A Teams workflow belongs to the person who made it: add a second owner, so that it lives on
when they leave.

## Text messages of the apps

An app can send a text message to a number, or to a person of the Organization for something urgent. They
leave through your own account at OVHcloud or Twilio, which bills you. Give its secret on stdin, and the
countries the apps may write to:

```sh
printf %s "$SECRET" | stackforge sms connect ovh --account sms-ab12345-1 --key "$APPLICATION_KEY" \
  --consumer "$CONSUMER_KEY" --sender Moreau --country +33 --state /var/lib/stackforge
printf %s "$SECRET" | stackforge sms connect twilio --account "$ACCOUNT_SID" --key "$API_KEY" \
  --sender Moreau --country +33,+32 --state /var/lib/stackforge
stackforge sms test +33612345678 --state /var/lib/stackforge
```

- The account is sealed in the Vault. An OVHcloud token needs `POST /sms/*/jobs` and
  `GET /sms/*/outgoing/*`, nothing more.
- Each app may send 500 messages a month, as the provider bills them. `stackforge sms limit 2000`
  changes it for all, `--app billing` for one, and 0 lets it send none.
- `stackforge sms list` shows what each app sent this month and what became of its messages. The number
  and the text are erased once the provider took the message.
- A person gives their own number in their account and proves it with a code. No app sees it.

## HTTPS

| `[https] mode` | Who has the certificate |
| -------------- | ----------------------- |
| `acme` (default) | The server gets one per address from Let's Encrypt and renews it. |
| `files` | You: `cert` and `key`, read again when the files change. |
| `proxy` | A reverse proxy in front. It must pass `Host` and set `X-Forwarded-For`. The server then listens on `127.0.0.1:8080`: in a container, set `listen = "0.0.0.0:8080"` and publish that port to the proxy only. |

## A domain of its own for an app

`helpdesk.apps.example.com` can be `support.example.com`:

1. In your DNS, make `support.example.com` name this server, like the other names.
2. Add it to `host.toml`, and restart the server:

```toml
[apps.helpdesk]
domains = ["support.example.com"]
```

The server gets its certificate by itself. When you give your own certificate, it must cover this
name too. People who open `helpdesk.apps.example.com` are sent to `support.example.com`, once it has
its certificate: until then nothing changes for them. They still sign in at
`sign-in.apps.example.com`. With several domains, the first one is where people are, and the others
lead there.

In the code of an app, `app.url("/tickets/12")` gives the full address of a page, wherever the app is.

## Backups

The server writes one encrypted file each day, in `/var/lib/stackforge/backups`, and keeps 30 of
them. All the data in it is of the same moment. `stackforge host backup` makes one now.

A backup on the disk that dies is no backup: copy it elsewhere with `after`, a command that gets
the file's path as its last argument.

```toml
[backup]
folder = "/var/lib/stackforge/backups"
key_file = "/etc/stackforge/recovery.key"
at = "03:00"   # UTC
keep = 30      # how many
days = 30      # and for how long each, if you want a limit
after = ["/usr/local/bin/copy-backup"]
```

Each backup is complete, the files people sent included: with many of them, keep fewer or give
`folder` a disk of its own. A backup that could fill the disk is refused, and the log says so.

Try one now and then: `stackforge host restore --check <file>` reads it to its end.

**To go back in time**, stop the server, run `stackforge host restore <file>`, start it. What was
there is set aside in the data folder.

**To start again on a new machine**, install the programs, write the recovery key in a file, and
run `stackforge host restore <file> --key-file <key>`. The server's file, its identity, its apps
and its data come back at the same paths.

After a restore, everyone signs in again, each [machine](machines.md) needs a new key, the
[directory of your company](sign-in.md#let-your-directory-add-and-remove-members) a new token, and each
[webhook](webhooks.md) is given again. A person disabled after the backup was made must be disabled
again. Mails that waited are not sent. An app removed after the backup was made stays removed, and
one that was erased does not come back; a new machine cannot know, so remove it there again. See
[Remove an app](remove-an-app.md).

If you give the Vault's key in `STACKFORGE_VAULT_KEY`, it is not in the backup: keep it too.

## Watch it

- `stackforge host status`: the apps, the mail, the certificates, the last backup.
- `http://127.0.0.1:9464/metrics` for Prometheus, and `/healthz`. Watch
  `stackforge_backup_last_success_timestamp_seconds`, `stackforge_certificate_expiry_seconds`,
  `stackforge_mail` and `stackforge_app_start_failures_total`.
- The log is on standard output (`journalctl -u stackforge`); `--json` writes a line of JSON per
  event. The server's own lines never hold a mail's text or a code; what an app prints is its own.

## What an app can reach

Each app runs in a process of its own that reads its own code, writes in a scratch folder and
speaks to the server, nothing else: not the other apps, not the server's files or keys, not the
network. It reaches the hosts its manifest declares through the server, never a private address.

A [connector](connectors.md) can reach an internal service or database when you name its host, and only then:
`STACKFORGE_PRIVATE_HOSTS=erp.lan,10.0.0.12` in the environment of the server.

On a system that cannot do it the server refuses to start, unless `isolate_apps = false` is
written under `[server]`: run then only apps you trust as much as the server itself.

The apps run under the same account as the server, and an app can open the Unix sockets that this
account can open: do not add it to a group such as `docker`. An app that found a hole in the Linux kernel
would reach the rest: keep the system up to date, and give the server a machine of its own.

## Heavy work

An app with a [compute](compute.md) needs two more things on the server: Docker, and
[gVisor](https://gvisor.dev/docs/user_guide/install/) (`runsc install`, then restart Docker), so that
a script never talks to the kernel of the machine. Without them the server refuses to install the app and says
what is missing. It does not work yet when the server itself runs in a container.

Whoever can speak to Docker is root on the machine, and an app could open Docker's socket as soon as the
server can. So the server does not take the socket, nor the group `docker`: it speaks to Docker at an
address of this machine, with a certificate. An app can open no such address, nor read the certificate.

Make the certificates, as root, in a folder that only root reads:

```bash
umask 077 && mkdir -p /etc/docker/stackforge && cd /etc/docker/stackforge
openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes -days 3650 \
  -subj "/CN=docker of this server" -keyout ca-key.pem -out ca.pem
for who in server client; do
  openssl req -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes \
    -subj "/CN=$who" -keyout $who-key.pem -out $who.csr
  printf "subjectAltName=IP:127.0.0.1\nextendedKeyUsage=${who}Auth\n" > $who.ext
  openssl x509 -req -in $who.csr -CA ca.pem -CAkey ca-key.pem -days 3650 \
    -extfile $who.ext -out $who.pem
done
install -d -o stackforge -g stackforge -m 0700 /etc/stackforge/docker
install -o stackforge -g stackforge -m 0400 ca.pem /etc/stackforge/docker/ca.pem
install -o stackforge -g stackforge -m 0400 client.pem /etc/stackforge/docker/cert.pem
install -o stackforge -g stackforge -m 0400 client-key.pem /etc/stackforge/docker/key.pem
```

Have Docker listen there (`sudo systemctl edit docker.service`):

```ini
[Service]
ExecStart=
ExecStart=/usr/bin/dockerd -H fd:// -H tcp://127.0.0.1:2376 --tlsverify \
  --tlscacert=/etc/docker/stackforge/ca.pem \
  --tlscert=/etc/docker/stackforge/server.pem --tlskey=/etc/docker/stackforge/server-key.pem
```

Tell the server (`sudo systemctl edit stackforge.service`), then restart both:

```ini
[Service]
Environment=DOCKER_HOST=tcp://127.0.0.1:2376 DOCKER_TLS_VERIFY=1
Environment=DOCKER_CERT_PATH=/etc/stackforge/docker
```

Always with `--tlsverify`: without it, any account of the machine could speak to Docker. With
`isolate_apps = false`, an app reads what the server reads, this certificate included.

## Update Stackforge

Replace the binary (or the image) and restart. Make a backup first: a new version may change the
form of the data, and only a restore goes back.

# Run the private Exchange preview on your own computer

This is a disposable, locally running development preview of the actual NowTrades Exchange. It does not use Render, a cloud database, a paid API, a remote provider, real credit records or your existing NowTrades account. It is not a real trading service.

## Windows

1. Extract the clean source ZIP, or check out the approved local-preview branch to a new folder.
2. Install the free official **Node.js 22 x64** distribution with npm from [nodejs.org](https://nodejs.org/en/download), if it is not installed already. On a Windows ARM computer, use the x64 build under x64 emulation; the bundled PostgreSQL binaries are x64.
3. Double-click `Start-Exchange.cmd`. The first launch installs the repository's locked dependencies and pinned free PostgreSQL platform tools from npm. Wait for the local preview URL to be printed.
4. Open the direct participant `/exchange` URL from the terminal. For one of the reviewer accounts, use the separate `/exchange-admin` URL instead. Both take you to the local sign-in screen. The mobile burger menu and desktop More menu display the **Exchange** link after you have signed in as an eligible preview account.
5. Choose the generated synthetic account (buyer or seller, their authorised signatory, or an Exchange reviewer). Copy the email/password from your own terminal. Add the listed authenticator setup key as a new time-based OTP account in your authenticator, then enter its current six-digit code. Do not use your real credentials or share the synthetic ones.
6. Keep the terminal open. Press **Ctrl+C** to end the local session and discard the disposable synthetic records. The next launch generates entirely new credentials and records.

## macOS / Linux

Install Node.js 22 with npm. From the clean source directory:

```sh
bash Start-Exchange.sh
```

Alternatively, the transparent four-step process on any supported desktop:

```sh
node scripts/exchange-local-preview.cjs --check
npm ci --no-audit --no-fund
node scripts/exchange-local-preview.cjs --setup
node scripts/exchange-local-preview.cjs
```

Once setup has completed, you can run the last command offline. On Linux, run as your normal user, not root. The pinned PostgreSQL platform package is cached in your own home folder; the per-launch PostgreSQL database, runtime copy and generated credentials are disposable. Windows x64, Linux x64/arm64 and macOS x64/arm64 are supported by the launcher. If you already have compatible local PostgreSQL binaries, specify their bin directory with `--pg-bin PATH`; the launcher still starts a new cluster with new credentials, never uses a preexisting database service.

## Scope and safeguards

- The preview binds HTTP and PostgreSQL only to IPv4 loopback (127.0.0.1), with private random ports and credentials. It is not accessible from another device over Wi-Fi or the public internet. On your PC, Chrome/Edge device emulation can be used to inspect mobile layouts. The earlier online-phone preview would require a separately authorised, secure remote arrangement; this package does not create one.
- Do not point it at an existing database or copy an existing `.env` or `.npmrc` file into the source folder. It rejects inherited database/provider configuration and builds in a fresh temporary runtime copy without existing data, uploads or logs.
- The normal account sign-in, OTP, membership roles, verified organisation workflow, private matches and settlement controls remain active. Every account and example record is synthetic.
- The local launcher blocks application-level and browser network access outside its own loopback services, so unrelated external features such as live postcode lookups are unavailable. The sandbox never contacts actual escrow providers or the official registry. External signing, funds release, credit transfers and real-world settlement are not possible. Do not upload real evidence or use real organisations' confidential data.
- Some simulated stages require separate authorised roles and independent synthetic fixture processing; no public simulator endpoint or staff settlement override is enabled.
- This is an evaluation environment, not a website deployment. No automatic billing, no paid services and no live integration credentials are configured.

If a prerequisite is missing, the launcher explains the next step instead of downloading a different version silently. If the database or HTTP startup check fails, it stops rather than attaching to an existing service. An abnormal interruption can leave a private temporary directory; the terminal reports it when graceful cleanup cannot be confirmed. Do not delete a PostgreSQL directory while its dedicated process is running.

## Independent code review

The local preview has been audited separately from the already-merged Exchange. The review tightened same-origin browser and API boundaries (including other localhost ports), direct startup environment validation, Windows filename aliases, the exact dedicated PG pool target and rollback, authentication/menu generation races, application network isolation, private credential file publication and interruption-safe process cleanup. Existing production and normal sandbox routes remain off unless configured by their existing rules; no Render changes were made. A local loopback development tool is not a security boundary against native malicious software running under your own operating-system account.

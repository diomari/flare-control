# SMS

Two-way SMS support uses SMSGate Private Server so a pre-bound phone number can text a specific agent and receive replies over SMS.

## What this supports

- Inbound SMS webhook ingestion
- Outbound SMS replies from runs, tasks, and schedules
- Bound sender numbers only
- Shared message routing with Telegram through generic inbound and outbound queue jobs

## SMSGate setup

1. Run SMS Gateway for Android in Private Server mode on an Android device with an active SIM.
2. Expose the SMSGate API base URL that the runtime can reach.
3. Configure SMSGate to POST inbound webhooks to `/api/integrations/sms/webhook`.
4. Set a signing key in SMSGate and mirror it in the API worker as `SMSGATE_WEBHOOK_SIGNING_KEY`.

## Runtime configuration

Add these values to `apps/runtime/.dev.vars` when running locally:

```bash
SMSGATE_API_BASE_URL=
SMSGATE_API_USERNAME=
SMSGATE_API_PASSWORD=
SMSGATE_DEFAULT_DEVICE_ID=
SMSGATE_DEFAULT_SIM_NUMBER=
```

Add this to `apps/api/.dev.vars`:

```bash
SMSGATE_WEBHOOK_SIGNING_KEY=
```

## Admin setup flow

In the admin messaging page:

1. Create an SMS account with the SMSGate `deviceId`.
2. Register an SMS channel with the gateway phone number.
3. Bind an allowed sender number to that channel and an agent.

Only sender numbers in the binding table can trigger an agent. Unknown numbers are ignored safely.

## Delivery behavior

- SMS replies are always sent as new outbound messages.
- Telegram edit-in-place behavior does not apply to SMS.
- Long agent outputs are trimmed before delivery to control segment count and cost.
- Tasks and schedules can target `sms` for either direct delivery or agent-backed delivery.

## Operational notes

- This is designed for a small number of Android gateway devices, not carrier-grade HA.
- Delivery speed and throughput depend on the device, SIM, carrier limits, and Android background execution behavior.
- If reliability matters more than transport cost, use a managed SMS provider instead of a self-hosted gateway.

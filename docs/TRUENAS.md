# TrueNAS

The **TrueNAS** widget shows a [TrueNAS](https://www.truenas.com) server on your network. Its **Show** option picks
the view:

- **Overview**: the server's name and version, how long it has been up, whether its pools are healthy, and the live CPU
  use and temperature, memory use (with the ZFS cache) and network traffic.
- **Pools**: each pool's health, the space used out of its usable space, its layout and disk count, its error count,
  and its last scrub or the resilver under way, then the boot pool.
- **Alerts**: the alerts TrueNAS shows in its bell menu that are not dismissed, the most severe first, with when each
  last occurred.
- **Disks**: each disk's name, model, size and pool, and its temperature: the last reading and the last hour's lowest
  and highest, in °C or °F as set in Settings › General.

The **TrueNAS** page template puts the four views on one page.

The agent on the computer asks TrueNAS, never the phone, and it only reads: it calls no method that changes anything on
the server, and none that reads the disks themselves (no SMART test, no disk temperature query), so a sleeping disk is
never woken for the widget. The disks' temperatures come from the graph TrueNAS already keeps (Reports › Disk), which
its own SMART service fills in on its own schedule.

It needs TrueNAS 25.04 or later (Community Edition, formerly SCALE): the agent uses the JSON-RPC API over a secure
WebSocket (`wss://<address>/api/current`), which replaced the REST API.

## Set it up

### 1. A read-only user and its key, in TrueNAS

1. In the TrueNAS web interface, open **Credentials › Users** and press **Add**. Give the user a name such as
   `phonebox`, turn on **Disable Password** (the key is all it needs), and in **Auxiliary Groups** pick
   `truenas_readonly_administrators`. That built-in group has the **Read-only Administrator** role (`READONLY_ADMIN`),
   which can read every page of the web interface and change nothing. Leave the shell as `nologin` and SSH off.
2. Create an API key for that user: open **API Keys** (in the user menu at the top right, or from the user's row in
   Credentials › Users), press **Add**, pick the `phonebox` user, and save. TrueNAS shows the key once: copy it.

Use a key of this read-only user, not one of `root` or of an administrator: the agent only reads, and a key that can
only read cannot do more if it ever leaks. TrueNAS revokes a key that is ever sent over plain HTTP, which is one reason
the agent only uses HTTPS.

The **Read-only Administrator** role is needed: `system.info`, which every view and **Test** read, requires
`READONLY_ADMIN`. A key with a narrower role is refused, and the widget says "The key's user may not read this". The
same role also covers the alerts (`ALERT_LIST_READ`) and the graphs (`REPORTING_READ`); it cannot dismiss an alert.

### 2. The server, in PhoneBox

1. In **Settings › General › TrueNAS servers**, press **Add a server** and enter a **Name** (what the phone shows),
   the **IP address**, the **Port** (the web interface's HTTPS port: 443 unless you changed it in System › General
   Settings › GUI), the **User** and the **API key**.
2. Press **Test**. The first time, it only reads the server's certificate and shows its fingerprint under the row:
   nothing else is sent, not even the key. Compare it with the certificate in TrueNAS (Credentials › Certificates, the
   certificate the web interface uses) if you want to be sure.
3. Press **Test** again. Now the agent connects to that certificate only, logs in with the key and asks for the
   server's name and version.
4. Turn on **Read TrueNAS servers** and save.
5. Add the **TrueNAS** widget to a page (**Web & data**). With **Server name** empty it shows the first server; with a
   name, that one. Put one widget on each view to see them side by side, or start a page from the **TrueNAS** template.

Up to four servers can be added. The server has to be on your local network: a private IPv4 address (`10.x`,
`172.16–31.x`, `192.168.x`), a link-local one, an IPv6 unique local one (`fd…`) or this computer. Any other address is
refused, and so is a name that resolves to none of these, before anything is sent. A name is looked up through this
computer's DNS resolver first; an IP address needs no lookup.

## The certificate

A TrueNAS server usually has its own self-signed certificate (`truenas_default`), which no system trust store can vouch
for. The agent does not turn the check off for it: it pins the certificate instead. The first **Test** reads its
SHA-256 fingerprint and shows it in Settings; once saved, the agent accepts that certificate and no other, and the key
is only ever sent inside a connection to it.

When the certificate changes (you renewed it, imported another one or reinstalled TrueNAS), the agent refuses the new
one before sending anything, and the widget says the certificate changed. **Test** then shows the new fingerprint with
**Pin the new certificate**: press it only if you changed the certificate yourself, then save.

## The API key

The key is write-only, like the MQTT password: the settings page shows that one is saved but never gets it back, and it
never reaches the phone or the log. **Remove the saved key**, under the server, removes it when you save. A saved key
stays with the server it was saved for: change the address, the port or the user and it has to be entered again.

A save keeps the previous settings file as `config.json.bak`, so a removed or replaced key stays there until the next
save. To retire a key, delete it in TrueNAS (API Keys): removing it from PhoneBox does not revoke it.

## What the widget shows

| | Where it comes from |
|---|---|
| Name, version, uptime | `system.info` (`hostname`, `version`, `uptime_seconds`); the phone counts the uptime on between reads. The serial number and the license in the same answer are dropped by the agent |
| Pools healthy / Needs attention | Each pool's `status`, `healthy` and `warning` from `pool.query` |
| CPU, temperature | The `reporting.realtime` event: `cpu.cpu.usage` and `cpu.cpu.temp` |
| Memory, ZFS cache | `memory.physical_memory_total` and `physical_memory_available`; `arc_size` |
| Network | The sum of `received_bytes_rate` and `sent_bytes_rate` of the interfaces whose link is up |
| Space | The pool's root dataset: `used` out of `used` + `available` (`pool.dataset.query`), as the web interface shows it; the raw size of the vdevs when the key cannot read the dataset |
| Layout, disks | The data vdevs' type (`MIRROR`, `RAIDZ1`…) and their disks |
| Errors | The read, write and checksum errors of every vdev and disk of the pool |
| Last scrub, resilver | The pool's `scan`: the end of the last scrub, or the progress of a scrub or resilver under way |
| Boot pool | `boot.get_state`, shown like a pool |
| Alerts | `alert.list`: the level, the text TrueNAS shows (`formatted`) and the last occurrence of each alert that is not dismissed, at most 20. The text is the server's own, so it can name a pool, a task or an address that tried to log in |
| Disks | `disk.query` (name, type, model, size, pool). The disk's identifier, which holds its serial number, stays with the agent: it only matches the disk to its graph |
| Disk temperature | The `disktemp` graph of the last hour (`reporting.netdata_graphs`, `reporting.netdata_get_data`): the last reading, the lowest and the highest. A disk is warm from 45 °C (HDD), 60 °C (SSD) or 70 °C (NVMe) and hot 10 °C above |

## When it asks the server

A server is connected to only while a **TrueNAS** widget on an enabled page (or in an enabled Smart Stack) shows it.
The agent then keeps one connection open, logs in with the key (`auth.login_ex`) and every 60 seconds calls
`system.info`, `pool.query`, `pool.dataset.query` (only the pools' root datasets, only their `used` and `available`)
and `boot.get_state`. While an **Overview** shows the server, it also subscribes to `reporting.realtime`, the live
figures TrueNAS pushes every few seconds to its own dashboard; with only **Pools** widgets it does not. While an
**Alerts** view shows it, each round also calls `alert.list`; while a **Disks** view does, the agent reads the disks
and their graph every 5 minutes (a disk warms slowly, and the graph itself is fed once a minute at most).

With no such widget, with the setting off or the server removed, the connection is closed and the agent does not ask
the server on its own. Only **Test** in Settings still connects once, when you press it. A server that does not answer
is tried again after 10 seconds, then 20, 40 and so on up to every 5 minutes; a refused or expired key, a missing role
or a changed certificate is tried again only every 5 minutes, as it will not fix itself.

The phone gets each server's name, the connection's state (and only the kind of an error) and what the table above
lists. It never gets the address, the port, the user, the key, the certificate's fingerprint or the serial number,
and it never contacts TrueNAS itself.

## Troubleshooting

| The widget says | Check |
|---|---|
| The server could not be reached | The IP address and the HTTPS port, and that the server is on. The web interface should open at `https://<address>:<port>` from the computer |
| TrueNAS refused the API key, or it belongs to another user | The **User** must be the user the key was created for; create a new key if in doubt |
| The API key has expired | Create a new key in TrueNAS (API Keys) and enter it, or remove the key's expiry date |
| The key's user may not read this | Add the user to `truenas_readonly_administrators`, see [above](#1-a-read-only-user-and-its-key-in-truenas) |
| The server's certificate changed | See [The certificate](#the-certificate) |
| The secure connection failed | The port: the web interface's HTTPS port, not its HTTP one (80) |
| Something answered, but not the TrueNAS API | The address and the port: something else answers there, or the HTTPS port is redirected |
| This TrueNAS version lacks the API the widget needs | Update to TrueNAS 25.04 or later |
| This address is not on your local network | Enter the server's local address (such as `192.168.1.20`), not a public one |

# tile38-viewer
A tool to visualise the state of events in Tile38

Zero configuration* - queries all geofence [channels](https://tile38.com/commands/setchan/) and [keys](https://tile38.com/commands/keys/) in your [Tile38](https://github.com/tidwall/tile38) instance.

Shows current state of items within tile38:
![Clip1](img/clip1.gif)

Highlights simple enter/exit/cross geofence events:
![Clip2](img/clip2.gif)

*May require some configuration.

# Quickstart - on server
```
wget https://raw.githubusercontent.com/leighghunt/tile38-viewer/master/docker-compose.yml
wget https://raw.githubusercontent.com/leighghunt/tile38-viewer/master/docker-environment-list
sudo docker-compose up -d
```
* Ensure that ports 80, 443 and 9851 are open to traffic.

## On local machine using [tile38-cli](https://tile38.com/topics/command-line-interface/):
```
$ tile38-cli -h <host>
<host>:9851> chans *
{"ok":true,"chans":[],"elapsed":"4.63µs"}
<host>:9851>
```


## Updating geofences in Tile38
```
SETCHAN buildingTiakiwai WITHIN traffic FENCE DETECT enter,exit,cross OBJECT {"type":"Polygon","coordinates":[[[174.77801,-41.27632],[174.77800,-41.27686],[174.77881,-41.27688],[174.77883,-41.27634],[174.77801,-41.27632]]]}

SETCHAN buildingRutherfordHouse WITHIN traffic FENCE DETECT enter,exit,cross OBJECT {"type":"Polygon","coordinates":[[[174.77861,-41.27881],[174.77893,-41.27917],[174.77895,-41.27916],[174.77900,-41.27919],[174.77921,-41.27907],[174.77920,-41.27906],[174.77927,-41.27902],[174.77922,-41.27898],[174.77925,-41.27895],[174.77921,-41.27889],[174.77924,-41.27886],[174.77926,-41.27888],[174.77943,-41.27870],[174.77949,-41.27873],[174.77959,-41.27863],[174.77926,-41.27847],[174.77861,-41.27881]]]}
```


## Updating points in Tile38
```
SET traffic Alice POINT -41.2763 174.7779
SET traffic Alice POINT -41.2763 174.7781
SET traffic Alice POINT -41.2763 174.7783
SET traffic Alice POINT -41.2764 174.7783

SET traffic Bob POINT -41.279823 174.779713
SET traffic Bob POINT -41.279575 174.779228
SET traffic Bob POINT -41.279269 174.778916
SET traffic Bob POINT -41.279091 174.778754
SET traffic Bob POINT -41.278963 174.778845
SET traffic Bob POINT -41.278867 174.778982
SET traffic Bob POINT -41.278763 174.778914
SET traffic Bob POINT -41.278634 174.778848
```

![TestResult](img/testResult.png)



# Default map view
The map opens at the position set by `MapView` in the viewer's [appsettings.json](src/viewer/appsettings.json):
```
"MapView": {
  "Latitude": -33.923413,
  "Longitude": 18.427477,
  "Zoom": 17
}
```
Change it in the file, or under **Default view** in the side panel. Saving from the panel updates `appsettings.json` on the server, so it applies to everyone using that viewer. Zoom is a whole number from 0 to 18.

When running in Docker, the file is inside the container, so saved values are lost when the container is recreated. To set them permanently, add `MapView:Latitude`, `MapView:Longitude` and `MapView:Zoom` to [docker-environment-list](docker-environment-list). These take precedence over values saved from the panel.



# Worker specification
The worker ([src/worker](src/worker)) is a .NET Core 2.2 console application that bridges Tile38 and the viewer. It subscribes to Tile38 pub/sub channels and forwards each message, unmodified, to the viewer's SignalR hub, which broadcasts it to connected browsers.

```
Tile38 --(pub/sub)--> worker --(SignalR)--> viewer /movementHub --(SignalR)--> browser
```

## Behaviour
On startup the worker connects to the hub and to Tile38, then runs the two scans below. Each scan repeats on its own timer so that new geofences and keys are picked up without a restart.

| Scan | Tile38 commands | Subscribes to | Hub method invoked |
| --- | --- | --- | --- |
| Geofences | `CHANS *` | Every channel except the worker's own `view<key>` channels | `emitGeoFence` |
| Keys | `KEYS *`, then `SETCHAN` for each key | The `view<key>` channel it creates for each key | `emitGeoJSON` |

For each key, the worker creates (or replaces) this channel in Tile38:
```
SETCHAN view<key> WITHIN <key> FENCE DETECT enter,exit,cross,inside BOUNDS -90 -180 90 180
```

Both hub methods take a single string argument: the JSON message published by Tile38.

Each channel is subscribed to only once, however many scans run. If the hub is unavailable at startup or the connection drops, the worker retries every 1 to 5 seconds until it connects. Messages received while disconnected are not queued.

## Configuration
Settings are loaded in this order, with later sources overriding earlier ones:
1. `appsettings.json` (required)
2. `appsettings.<environment>.json` (optional), where `<environment>` is the lowercased value of the `EnvironmentName` environment variable
3. `appsettings.secret.json` (optional)
4. Environment variables

| Setting | Default | Docker Compose value | Description |
| --- | --- | --- | --- |
| `ConnectionStrings:Tile38Connection` | `localhost:9851` | `tile38:9851` | Tile38 host and port |
| `ConnectionStrings:HubConnection` | `http://localhost:5000/movementHub` | `http://tile38-viewer/movementHub` | URL of the viewer's SignalR hub |
| `AllowInvalidHubCertificate` | `false` | *(not set)* | Set to `true` to skip TLS certificate validation for the hub, for example with a self-signed development certificate. Do not use in production |
| `ScanForNewGeoFences_ms` | `60000` | `60000` | Interval between geofence scans, in milliseconds |
| `ScanForNewKeys_ms` | `60000` | `60000` | Interval between key scans, in milliseconds |
| `NLogConfigurationFilePath` | `nlog.config` | *(not set)* | Path to the NLog configuration file |

The Docker Compose values are set in [docker-environment-list](docker-environment-list).

## Running locally
Requires the .NET Core 2.2 SDK, with Tile38 and the viewer already running:
```
cd src/worker
dotnet run
```

The viewer redirects HTTP to HTTPS in local development, so trust its development certificate first with `dotnet dev-certs https --trust`, or set `AllowInvalidHubCertificate` to `true`.

Or build the Docker image from the repository root:
```
docker build -t tile38-worker src/worker
```

## Logging
Logs are written with NLog to the console (Info and above) and to `./logs/`:

| File | Minimum level | Archived | Archives kept |
| --- | --- | --- | --- |
| `tile38-listener-debug.log` | Debug | Hourly | 24 |
| `tile38-listener-info.log` | Info | Daily | 7 |
| `tile38-listener-warn.log` | Warn | Daily | 7 |
| `tile38-listener-error.log` | Error | Daily | 30 |

## Reserved channel names
The worker owns the channel named `view<key>` for each key (for example `viewtraffic` for the key `traffic`) and overwrites any existing channel with that name. Other names starting with `view` are fine to use for your own geofences.



# Walkthrough start on Ubuntu Server 18.04 LTS (HVM)
https://docs.docker.com/install/linux/docker-ce/ubuntu/
```
$ sudo apt-get update

$ sudo apt-get install \
    apt-transport-https \
    ca-certificates \
    curl \
    gnupg-agent \
    software-properties-common

$ curl -fsSL https://download.docker.com/linux/ubuntu/gpg | sudo apt-key add -

$ sudo apt-key fingerprint 0EBFCD88

pub   rsa4096 2017-02-22 [SCEA]
  9DC8 5822 9FC7 DD38 854A  E2D8 8D81 803C 0EBF CD88
uid           [ unknown] Docker Release (CE deb) <docker@docker.com>
sub   rsa4096 2017-02-22 [S]

$ sudo add-apt-repository \
   "deb [arch=amd64] https://download.docker.com/linux/ubuntu \
   $(lsb_release -cs) \
   stable"

$ sudo apt-get update

$ sudo apt-get install docker-ce docker-ce-cli containerd.io

$ sudo docker run hello-world

$ sudo curl -L "https://github.com/docker/compose/releases/download/1.24.1/docker-compose-$(uname -s)-$(uname -m)" -o /usr/local/bin/docker-compose

$ sudo chmod +x /usr/local/bin/docker-compose

$ docker-compose --version
docker-compose version 1.24.1, build 4667896b

$ wget https://raw.githubusercontent.com/leighghunt/tile38-viewer/master/docker-compose.yml
$ wget https://raw.githubusercontent.com/leighghunt/tile38-viewer/master/docker-environment-list
$ sudo docker-compose up -d
```

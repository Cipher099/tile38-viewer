// Fullscreen Tile38 map with a dockable control panel.
// The panel lets you pick a collection (key) and follow a single object in it.

(function () {
    'use strict';

    // ---------------------------------------------------------------------
    // Configuration
    // ---------------------------------------------------------------------

    var tileLayerOSM = 'https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png';

    // Available Thunderforest themes: transport, cycle, landscape, outdoors, transport-dark,
    // spinal-map, pioneer, mobile-atlas, neighbourhood
    // var tileLayerThunderforest = 'https://{s}.tile.thunderforest.com/transport/{z}/{x}/{y}{r}.png';

    var tileLayerUrl = tileLayerOSM;

    var historicTrailLength = 5;
    var historicTrailWeight = 5;
    var followPollInterval_ms = 1000;
    var followZoomLevel = 17;
    var maxListedObjects = 500;

    var defaultMarkerStyle = { color: '#3388ff', fillColor: '#3388ff', fillOpacity: 0.5, radius: 10 };
    var followedMarkerStyle = { color: '#d9480f', fillColor: '#fd7e14', fillOpacity: 0.8, radius: 14 };

    // Objects whose id starts with this (ignoring case) are drawn as a train instead of a circle.
    var trainIdPrefix = 'trn';
    var trainIcon = L.divIcon({
        className: 'train-marker',
        iconSize: [28, 28],
        tooltipAnchor: [0, -8],
        html: '<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="currentColor" fill-rule="evenodd" d="'
            + 'M8 3h8a3 3 0 0 1 3 3v9a3 3 0 0 1-3 3l2 3h-2.4l-1.3-2H9.7l-1.3 2H6l2-3a3 3 0 0 1-3-3V6a3 3 0 0 1 3-3z'
            + 'M7 7v4h10V7z'
            + 'M8.5 13a1.3 1.3 0 1 0 0 2.6 1.3 1.3 0 0 0 0-2.6z'
            + 'M15.5 13a1.3 1.3 0 1 0 0 2.6 1.3 1.3 0 0 0 0-2.6z"/></svg>'
    });

    var storage = {
        get: function (name, fallback) {
            try { var v = window.localStorage.getItem('tile38viewer.' + name); return v === null ? fallback : v; }
            catch (e) { return fallback; }
        },
        set: function (name, value) {
            try { window.localStorage.setItem('tile38viewer.' + name, value); } catch (e) { /* ignore */ }
        }
    };

    // ---------------------------------------------------------------------
    // State
    // ---------------------------------------------------------------------

    var keys = [];
    var currentKey = null;
    var objectIds = [];
    var mapGeoFences = {};
    var geoFenceState = {};
    var markers = {};
    var trails = {};

    // { key, id, timer, lastSeen }
    var followed = null;

    // ---------------------------------------------------------------------
    // Map
    // ---------------------------------------------------------------------

    // The default view comes from MapView in appsettings.json, via the page.
    var defaultView = document.getElementById('map').dataset;
    var map = L.map('map', { worldCopyJump: true })
        .setView([Number(defaultView.latitude), Number(defaultView.longitude)], Number(defaultView.zoom));

    L.tileLayer(tileLayerUrl, {
        attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
    }).addTo(map);

    map.on('moveend', function () {
        callWithin(true);
    });

    // Dragging the map hands control back to the user.
    map.on('dragstart', function () {
        stopFollowing();
    });

    // ---------------------------------------------------------------------
    // Control panel: docking and collapsing
    // ---------------------------------------------------------------------

    var panel = document.getElementById('control-panel');
    var dockButton = document.getElementById('cp-dock');
    var collapseButton = document.getElementById('cp-collapse');
    var showButton = document.getElementById('cp-show');

    var dockSide = storage.get('dock', 'left') === 'right' ? 'right' : 'left';
    var collapsed = storage.get('collapsed', 'false') === 'true';

    function applyPanelLayout() {
        var other = dockSide === 'left' ? 'right' : 'left';

        panel.classList.remove('dock-' + other);
        panel.classList.add('dock-' + dockSide);
        showButton.classList.remove('dock-' + other);
        showButton.classList.add('dock-' + dockSide);

        var label = 'Move panel to the ' + other;
        dockButton.title = label;
        dockButton.setAttribute('aria-label', label);

        panel.hidden = collapsed;
        showButton.hidden = !collapsed;
        collapseButton.setAttribute('aria-expanded', String(!collapsed));

        // Keep Leaflet's zoom buttons clear of the panel.
        map.zoomControl.setPosition(dockSide === 'left' ? 'topright' : 'topleft');
    }

    dockButton.addEventListener('click', function () {
        dockSide = dockSide === 'left' ? 'right' : 'left';
        storage.set('dock', dockSide);
        applyPanelLayout();
        recentreOnFollowed(false);
    });

    collapseButton.addEventListener('click', function () {
        collapsed = true;
        storage.set('collapsed', 'true');
        applyPanelLayout();
        showButton.focus();
        recentreOnFollowed(false);
    });

    showButton.addEventListener('click', function () {
        collapsed = false;
        storage.set('collapsed', 'false');
        applyPanelLayout();
        collapseButton.focus();
        recentreOnFollowed(false);
    });

    applyPanelLayout();

    // Width of map hidden behind the panel, signed: positive when docked left.
    function panelOffsetPx() {
        if (collapsed) {
            return 0;
        }
        var rect = panel.getBoundingClientRect();
        var mapWidth = map.getSize().x;
        // Don't offset on narrow screens where the panel covers most of the map.
        if (rect.width > mapWidth * 0.6) {
            return 0;
        }
        var covered = dockSide === 'left' ? rect.right : mapWidth - rect.left;
        return dockSide === 'left' ? covered : -covered;
    }

    // Centre a point in the part of the map not covered by the panel.
    function centreOn(latlng, zoom) {
        zoom = zoom === undefined ? map.getZoom() : zoom;
        var offset = panelOffsetPx() / 2;
        var point = map.project(latlng, zoom).subtract([offset, 0]);
        map.setView(map.unproject(point, zoom), zoom, { animate: true });
    }

    // ---------------------------------------------------------------------
    // Control panel: collection, object list, follow
    // ---------------------------------------------------------------------

    var keySelect = document.getElementById('cp-key');
    var filterInput = document.getElementById('cp-filter');
    var objectList = document.getElementById('cp-objects');
    var objectCount = document.getElementById('cp-object-count');
    var refreshButton = document.getElementById('cp-refresh');
    var geoFenceList = document.getElementById('cp-geofences');
    var followStatus = document.getElementById('cp-follow-status');
    var followDetails = document.getElementById('cp-follow-details');
    var followPos = document.getElementById('cp-follow-pos');
    var followTime = document.getElementById('cp-follow-time');
    var followZoom = document.getElementById('cp-follow-zoom');
    var unfollowButton = document.getElementById('cp-unfollow');

    objectList.setAttribute('data-empty', 'Loading…');
    geoFenceList.setAttribute('data-empty', 'Loading…');

    followZoom.checked = storage.get('followZoom', 'false') === 'true';
    followZoom.addEventListener('change', function () {
        storage.set('followZoom', String(followZoom.checked));
        recentreOnFollowed(true);
    });

    keySelect.addEventListener('change', function () {
        selectKey(keySelect.value);
    });

    filterInput.addEventListener('input', renderObjectList);
    refreshButton.addEventListener('click', loadObjectIds);
    unfollowButton.addEventListener('click', stopFollowing);

    function selectKey(key) {
        if (key === currentKey) {
            return;
        }
        stopFollowing();
        clearMarkers();
        currentKey = key;
        storage.set('key', key);
        keySelect.value = key;
        loadObjectIds();
        callWithin(false);
    }

    function loadObjectIds() {
        if (!currentKey) {
            return;
        }
        var key = currentKey;
        $.getJSON('api/Tile38/SCAN/' + encodeURIComponent(key), function (ids) {
            if (key !== currentKey) {
                return;
            }
            objectIds = ids;
            objectList.setAttribute('data-empty', 'No objects in ' + key);
            renderObjectList();
        }).fail(function (err) {
            console.error('Error scanning ' + key, err);
            objectList.setAttribute('data-empty', 'Could not load objects');
            objectIds = [];
            renderObjectList();
        });
    }

    function renderObjectList() {
        var filter = filterInput.value.trim().toLowerCase();
        var matches = filter
            ? objectIds.filter(function (id) { return id.toLowerCase().indexOf(filter) !== -1; })
            : objectIds;

        objectCount.textContent = filter
            ? '(' + matches.length + ' of ' + objectIds.length + ')'
            : '(' + objectIds.length + ')';

        objectList.innerHTML = '';
        matches.slice(0, maxListedObjects).forEach(function (id) {
            var li = document.createElement('li');
            var button = document.createElement('button');
            button.type = 'button';
            button.dataset.id = id;
            button.title = 'Follow ' + id;
            if (followed && followed.id === id) {
                button.classList.add('active');
                button.setAttribute('aria-selected', 'true');
            }
            var text = document.createElement('span');
            text.className = 'cp-item-text';
            text.textContent = id;
            button.appendChild(text);
            button.addEventListener('click', function () {
                startFollowing(currentKey, id);
            });
            li.appendChild(button);
            objectList.appendChild(li);
        });

        if (matches.length > maxListedObjects) {
            var more = document.createElement('li');
            more.className = 'cp-item-text';
            more.style.padding = '0.3rem 0.5rem';
            more.style.color = '#adb5bd';
            more.textContent = (matches.length - maxListedObjects) + ' more – refine the filter';
            objectList.appendChild(more);
        }
    }

    function renderGeoFenceList() {
        geoFenceList.innerHTML = '';
        Object.keys(mapGeoFences).sort().forEach(function (name) {
            var li = document.createElement('li');
            var button = document.createElement('button');
            button.type = 'button';
            button.title = 'Zoom to ' + name;

            var dot = document.createElement('span');
            dot.className = 'cp-dot' + (geoFenceState[name] ? ' ' + geoFenceState[name] : '');
            var text = document.createElement('span');
            text.className = 'cp-item-text';
            text.textContent = name;

            button.appendChild(dot);
            button.appendChild(text);
            button.addEventListener('click', function () {
                stopFollowing();
                map.fitBounds(mapGeoFences[name].getBounds(), { maxZoom: 18 });
                mapGeoFences[name].openPopup();
            });
            li.appendChild(button);
            geoFenceList.appendChild(li);
        });
    }

    // ---------------------------------------------------------------------
    // Control panel: default view
    // ---------------------------------------------------------------------

    var viewLat = document.getElementById('cp-view-lat');
    var viewLng = document.getElementById('cp-view-lng');
    var viewZoom = document.getElementById('cp-view-zoom');
    var viewSave = document.getElementById('cp-view-save');
    var viewStatus = document.getElementById('cp-view-status');

    function setViewStatus(message, isError) {
        viewStatus.textContent = message;
        viewStatus.classList.toggle('error', isError);
    }

    document.getElementById('cp-view-current').addEventListener('click', function () {
        var centre = map.getCenter().wrap();
        viewLat.value = centre.lat.toFixed(6);
        viewLng.value = centre.lng.toFixed(6);
        viewZoom.value = map.getZoom();
        setViewStatus('Not saved yet', false);
    });

    // The browser checks the fields' ranges before this fires.
    document.getElementById('cp-view-form').addEventListener('submit', function (event) {
        event.preventDefault();
        var view = {
            latitude: Number(viewLat.value),
            longitude: Number(viewLng.value),
            zoom: Number(viewZoom.value)
        };

        viewSave.disabled = true;
        setViewStatus('Saving…', false);

        $.ajax({
            url: 'Home/MapView',
            method: 'POST',
            contentType: 'application/json',
            data: JSON.stringify(view)
        }).done(function () {
            setViewStatus('Saved', false);
            stopFollowing();
            map.setView([view.latitude, view.longitude], view.zoom);
        }).fail(function (err) {
            console.error('Error saving default view', err);
            setViewStatus((err.responseJSON && err.responseJSON.message) || 'Could not save the default view', true);
        }).always(function () {
            viewSave.disabled = false;
        });
    });

    // ---------------------------------------------------------------------
    // Following
    // ---------------------------------------------------------------------

    function startFollowing(key, id) {
        stopFollowing();

        followed = { key: key, id: id, timer: null, lastSeen: null };

        followStatus.className = 'cp-follow-status active';
        followStatus.textContent = 'Following ' + id;
        followStatus.title = key + ' / ' + id;
        followDetails.hidden = false;
        followPos.textContent = '…';
        followTime.textContent = '…';
        unfollowButton.disabled = false;

        styleMarkers();
        renderObjectList();

        // Fetch immediately to centre, then keep polling: the object may be outside
        // the visible bounds, which WITHIN (and so the regular refresh) won't cover.
        pollFollowed(true);
        followed.timer = setInterval(function () { pollFollowed(false); }, followPollInterval_ms);
    }

    function stopFollowing() {
        if (!followed) {
            return;
        }
        clearInterval(followed.timer);
        followed = null;

        followStatus.className = 'cp-follow-status idle';
        followStatus.textContent = 'Not following';
        followStatus.title = '';
        followDetails.hidden = true;
        unfollowButton.disabled = true;

        styleMarkers();
        renderObjectList();
    }

    function pollFollowed(initial) {
        if (!followed) {
            return;
        }
        var target = followed;
        $.getJSON('api/Tile38/GET/' + encodeURIComponent(target.key) + '/' + encodeURIComponent(target.id), function (data) {
            if (followed !== target) {
                return;
            }
            var latlng = latLngOfObject(data.object);
            if (!latlng) {
                setFollowLost('Object has no position');
                return;
            }
            updatePosition({ id: target.id, key: target.key, coordinates: [latlng.lat, latlng.lng] });
            if (initial) {
                recentreOnFollowed(true);
            }
        }).fail(function (err) {
            if (followed !== target) {
                return;
            }
            setFollowLost(err.status === 404 ? target.id + ' no longer exists' : 'Could not reach Tile38');
        });
    }

    function setFollowLost(message) {
        followStatus.className = 'cp-follow-status lost';
        followStatus.textContent = message;
    }

    function onFollowedMoved(latlng) {
        followed.lastSeen = new Date();
        followStatus.className = 'cp-follow-status active';
        followStatus.textContent = 'Following ' + followed.id;
        followPos.textContent = latlng.lat.toFixed(6) + ', ' + latlng.lng.toFixed(6);
        followTime.textContent = followed.lastSeen.toLocaleTimeString();
        recentreOnFollowed(false);
    }

    function recentreOnFollowed(allowZoom) {
        if (!followed || !markers[followed.id]) {
            return;
        }
        var zoom = allowZoom && followZoom.checked ? Math.max(map.getZoom(), followZoomLevel) : map.getZoom();
        centreOn(markers[followed.id].getLatLng(), zoom);
    }

    // Accepts a GeoJSON geometry or feature; returns a point, or the centre of other shapes.
    function latLngOfObject(obj) {
        if (!obj || typeof obj !== 'object') {
            return null;
        }
        var geometry = obj.type === 'Feature' ? obj.geometry : obj;
        if (geometry && geometry.type === 'Point') {
            return L.latLng(geometry.coordinates[1], geometry.coordinates[0]);
        }
        try {
            var bounds = L.geoJSON(obj).getBounds();
            return bounds.isValid() ? bounds.getCenter() : null;
        } catch (e) {
            return null;
        }
    }

    // ---------------------------------------------------------------------
    // Markers
    // ---------------------------------------------------------------------

    function isFollowed(id) {
        return followed !== null && followed.id === id;
    }

    function isTrain(id) {
        return id.toLowerCase().indexOf(trainIdPrefix.toLowerCase()) === 0;
    }

    function styleMarker(id) {
        var marker = markers[id];
        if (isTrain(id)) {
            marker.getElement().classList.toggle('followed', isFollowed(id));
            marker.setZIndexOffset(isFollowed(id) ? 1000 : 0);
            return;
        }
        var style = isFollowed(id) ? followedMarkerStyle : defaultMarkerStyle;
        marker.setStyle(style);
        marker.setRadius(style.radius);
        if (isFollowed(id)) {
            marker.bringToFront();
        }
    }

    function styleMarkers() {
        Object.keys(markers).forEach(styleMarker);
    }

    function clearMarkers() {
        Object.keys(markers).forEach(function (id) {
            map.removeLayer(markers[id]);
        });
        Object.keys(trails).forEach(function (id) {
            trails[id].forEach(function (trail) { map.removeLayer(trail); });
        });
        markers = {};
        trails = {};
    }

    function updatePosition(data) {
        var newLatLng = [data.coordinates[0], data.coordinates[1]];
        var marker = markers[data.id];

        if (marker) {
            var prev = marker.getLatLng();
            var prevLatLng = [prev.lat, prev.lng];

            if (prevLatLng[0] === newLatLng[0] && prevLatLng[1] === newLatLng[1]) {
                return;
            }

            var historicMarker = L.polyline([prevLatLng, newLatLng], {
                color: isFollowed(data.id) ? followedMarkerStyle.color : defaultMarkerStyle.color,
                weight: historicTrailWeight,
                interactive: false
            }).addTo(map);

            if (!trails[data.id]) {
                trails[data.id] = [];
            }

            trails[data.id].push(historicMarker);
            var opacity = 1;
            var weight = historicTrailWeight;
            for (var index = trails[data.id].length - 1; index >= 0; --index) {
                trails[data.id][index].setStyle({ opacity: opacity, weight: weight });
                opacity -= 1 / historicTrailLength;
                weight -= historicTrailWeight / historicTrailLength;
                if (opacity <= 0) {
                    map.removeLayer(trails[data.id].shift());
                }
            }

            marker.setLatLng(newLatLng);
        } else {
            marker = isTrain(data.id)
                ? L.marker(newLatLng, { icon: trainIcon })
                : L.circleMarker(newLatLng, defaultMarkerStyle);
            marker.addTo(map);
            marker.bindTooltip(data.name || data.id, { direction: 'top', offset: [0, -8] });
            marker.on('click', function () {
                startFollowing(data.key || currentKey, data.id);
            });
            markers[data.id] = marker;
        }

        if (isFollowed(data.id)) {
            styleMarker(data.id);
            onFollowedMoved(marker.getLatLng());
        }
    }

    // ---------------------------------------------------------------------
    // Tile38 queries
    // ---------------------------------------------------------------------

    function clamp(value, min, max) {
        return Math.min(Math.max(value, min), max);
    }

    function callWithin(updatedPosition) {
        if (!currentKey) {
            return;
        }
        var key = currentKey;
        var bounds = map.getBounds();
        $.getJSON('api/Tile38/WITHIN'
            + '/' + encodeURIComponent(key)
            + '/' + clamp(bounds.getSouth(), -90, 90)
            + '/' + clamp(bounds.getWest(), -180, 180)
            + '/' + clamp(bounds.getNorth(), -90, 90)
            + '/' + clamp(bounds.getEast(), -180, 180)
            + '/' + updatedPosition,
            function (data) {
                if (key !== currentKey) {
                    return;
                }
                data.features.forEach(function (feature) {
                    updatePosition({
                        id: feature.properties.id,
                        key: key,
                        coordinates: [feature.geometry.coordinates[1], feature.geometry.coordinates[0]],
                        name: feature.properties.shipname
                    });
                });
            })
            .fail(function (err) {
                console.error('Error calling WITHIN', err);
            });
    }

    $.getJSON('api/Tile38/GeoFences', function (data) {
        if (data.features.length > 0) {
            L.geoJson(data, {
                onEachFeature: function (feature, layer) {
                    layer.bindPopup('<p>' + $('<div>').text(feature.properties.Name).html() + '</p>');
                    mapGeoFences[feature.properties.Name] = layer;
                }
            }).addTo(map);

            geoFenceList.setAttribute('data-empty', 'No geofences');
        } else {
            console.warn('Geofences collection is empty.');
            geoFenceList.setAttribute('data-empty', 'No geofences – reload after adding some to Tile38');
        }
        renderGeoFenceList();
    }).fail(function (err) {
        console.error('Error getting GeoFences', err);
        geoFenceList.setAttribute('data-empty', 'Could not load geofences');
        renderGeoFenceList();
    });

    $.getJSON('api/Tile38/KEYS/*', function (data) {
        keys = data;
        keySelect.innerHTML = '';

        if (keys.length === 0) {
            console.warn('Keys collection is empty.');
            keySelect.disabled = true;
            keySelect.appendChild(new Option('No collections', ''));
            objectList.setAttribute('data-empty', 'No collections – reload after adding data to Tile38');
            renderObjectList();
            return;
        }

        keys.forEach(function (key) {
            keySelect.appendChild(new Option(key, key));
        });

        var savedKey = storage.get('key', null);
        selectKey(keys.indexOf(savedKey) !== -1 ? savedKey : keys[0]);
    }).fail(function (err) {
        console.error('Error getting keys', err);
        keySelect.disabled = true;
        objectList.setAttribute('data-empty', 'Could not load collections');
        renderObjectList();
    });

    // ---------------------------------------------------------------------
    // Live updates
    // ---------------------------------------------------------------------

    $.getJSON('Home/Settings', function (settings) {
        if (settings == null) {
            return;
        }

        setInterval(function () { callWithin(false); }, settings.refreshInterval * 1000);

        var connection = new signalR.HubConnectionBuilder()
            .withUrl('/movementHub')
            .configureLogging(signalR.LogLevel.Information)
            .build();

        connection.on('emitGeoFence', function (message) {
            var data = JSON.parse(message);
            var geoFence = mapGeoFences[data.hook];

            if (geoFence) {
                var entered = data.detect === 'enter' || data.detect === 'cross';
                geoFence.setStyle({ color: entered ? 'green' : 'red' });
                geoFenceState[data.hook] = entered ? 'enter' : 'exit';
                renderGeoFenceList();
            }
        });

        if (settings.useWebSocketsForMovementUpdates) {
            connection.on('emitGeoJSON', function (message) {
                var data;
                try {
                    data = JSON.parse(message);
                } catch (e) {
                    return; // e.g. plain-text greetings from the server
                }

                if (!data.object || (data.key && data.key !== currentKey)) {
                    return;
                }

                var latlng = latLngOfObject(data.object);
                if (!latlng) {
                    return;
                }

                var name = data.object.properties && data.object.properties.Name;
                updatePosition({
                    id: data.id,
                    key: data.key || currentKey,
                    coordinates: [latlng.lat, latlng.lng],
                    name: name || data.id
                });
            });
        }

        connection.start().catch(function (err) {
            console.error('Could not connect to movement hub', err);
        });
    }).fail(function (err) {
        console.error('Error getting settings', err);
    });
})();

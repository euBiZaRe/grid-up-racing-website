const assert = require('assert');
const fs = require('fs');
const path = require('path');

const api = require('../js/event-interest.js');

function runTests() {
    let passed = 0;

    // 1. Time slots resolution
    {
        const resDefault = api.resolveEventTimeSlots({ id: 'daytona-24-2027', name: 'Daytona 24' }, null);
        assert.strictEqual(resDefault.isApproximate, true);
        assert(resDefault.slots.includes('Friday 7:00 AM GMT'));
        assert(resDefault.slots.includes('Friday 5:00 PM GMT'));
        assert(resDefault.slots.includes('Saturday 12:00 AM GMT'));
        assert(resDefault.slots.includes('Saturday 1:00 PM GMT'));
        assert(resDefault.slots.includes('Flexible / Any time'));
        assert.strictEqual(resDefault.timezone, 'GMT / UTC');

        const resEventSlots = api.resolveEventTimeSlots({
            id: 'imsa-classic-500',
            slots: ['#1: Friday 22:00 GMT', '#2: Saturday 12:00 GMT']
        }, null);
        assert.strictEqual(resEventSlots.isApproximate, false);
        assert.strictEqual(resEventSlots.slots.length, 3); // 2 event slots + Flexible fallback

        const resConfig = api.resolveEventTimeSlots({ id: 'daytona-24-2027' }, {
            time_slots: ['Slot A 12:00 GMT', 'Slot B 18:00 GMT'],
            timezone: 'UTC',
            allow_alternative_slot: false
        });
        assert.deepStrictEqual(resConfig.slots, ['Slot A 12:00 GMT', 'Slot B 18:00 GMT']);
        assert.strictEqual(resConfig.allowAlternative, false);

        // Local time formatting
        const formattedGmt = api.formatSlotWithLocalTime('Friday 7:00 AM GMT', { startDate: '2027-01-15T00:00:00Z' });
        assert(formattedGmt.startsWith('Friday 7:00 AM GMT (Your time: '));
        assert.strictEqual(api.formatSlotWithLocalTime('Flexible / Any time', {}), 'Flexible / Any time');
        assert.strictEqual(api.formatSlotWithLocalTime('#1: Friday 22:00 GMT (6:00PM EDT)', {}), '#1: Friday 22:00 GMT (6:00PM EDT)');
        passed++;
    }

    // 2. Eligible car/class resolution
    {
        const carsFromClasses = api.resolveEventCars({ classes: ['GTP', 'LMP2', 'GT3'] }, null);
        assert.deepStrictEqual(carsFromClasses.map(c => c.label), ['GTP', 'LMP2', 'GT3']);

        const carsFromConfig = api.resolveEventCars({ classes: ['GTP', 'LMP2', 'GT3'] }, {
            eligible_cars: [
                { label: 'Porsche 963 GTP', carClass: 'GTP' },
                { label: 'Ferrari 296 GT3', carClass: 'GT3' }
            ]
        });
        assert.strictEqual(carsFromConfig.length, 2);
        assert.strictEqual(carsFromConfig[0].label, 'Porsche 963 GTP');
        assert.strictEqual(carsFromConfig[0].carClass, 'GTP');
        assert(!carsFromConfig.some(c => c.carClass === 'LMP2'));

        const grouped = api.resolveEventClassOptions({ classes: ['GTP', 'LMP2', 'GT3'] }, null);
        assert.strictEqual(grouped.length, 3);
        const gtpGroup = grouped.find(g => g.carClass === 'GTP');
        const lmp2Group = grouped.find(g => g.carClass === 'LMP2');
        const gt3Group = grouped.find(g => g.carClass === 'GT3');
        assert(gtpGroup && gtpGroup.cars.length > 1);
        assert(lmp2Group && lmp2Group.cars.length === 1 && lmp2Group.cars[0] === 'Dallara P217');
        assert(gt3Group && gt3Group.cars.includes('Ferrari 296 GT3'));

        const groupedConfig = api.resolveEventClassOptions({ classes: ['GTP', 'GT3'] }, {
            eligible_cars: ['Porsche 963 GTP', 'BMW M Hybrid V8', 'Ferrari 296 GT3']
        });
        assert.deepStrictEqual(groupedConfig.find(g => g.carClass === 'GTP').cars, ['Porsche 963 GTP', 'BMW M Hybrid V8']);
        assert.deepStrictEqual(groupedConfig.find(g => g.carClass === 'GT3').cars, ['Ferrari 296 GT3']);
        passed++;
    }

    // 3. Config open/lock/window checks
    {
        const now = Date.parse('2026-12-22T12:00:00Z');
        assert.strictEqual(api.isConfigOpen(null, now).open, true);
        assert.strictEqual(api.isConfigOpen({ enabled: false }, now).open, false);
        assert.strictEqual(api.isConfigOpen({ enabled: true, locked: true }, now).open, false);
        assert.strictEqual(api.isConfigOpen({ enabled: true, locked: false, opens_at: '2026-12-23T00:00:00Z' }, now).open, false);
        assert.strictEqual(api.isConfigOpen({ enabled: true, locked: false, closes_at: '2026-12-21T00:00:00Z' }, now).open, false);
        assert.strictEqual(api.isConfigOpen({
            enabled: true,
            locked: false,
            opens_at: '2026-12-20T00:00:00Z',
            closes_at: '2026-12-30T00:00:00Z'
        }, now).open, true);
        passed++;
    }

    // 4. Filtering & Sorting + Discord Message Generator (synthetic fixtures)
    {
        const syntheticRegs = [
            {
                id: 'r1',
                driver_name: 'Matty Roberts',
                user_id: 'uid_secret_1',
                preferred_time_slot: 'Saturday Evening',
                alternative_time_slot: 'Sunday Daytime',
                preferred_car: 'Ferrari 296 GT3',
                preferred_class: 'GT3',
                additional_notes: 'PRIVATE NOTE SHOULD NOT APPEAR IN DISCORD',
                status: 'Interested',
                created_at: '2026-12-22T10:00:00Z'
            },
            {
                id: 'r2',
                driver_name: 'Martyn Cook',
                user_id: 'uid_secret_2',
                preferred_time_slot: 'Saturday Evening',
                preferred_car: 'Porsche 963',
                preferred_class: 'GTP',
                additional_notes: 'Another private note',
                status: 'Under Review',
                created_at: '2026-12-22T11:00:00Z'
            },
            {
                id: 'r3',
                driver_name: 'Withdrawn Driver',
                user_id: 'uid_secret_3',
                preferred_time_slot: 'Saturday Evening',
                preferred_car: 'GT3',
                preferred_class: 'GT3',
                status: 'Withdrawn',
                created_at: '2026-12-22T09:00:00Z'
            },
            {
                id: 'r4',
                driver_name: 'Alex Driver',
                user_id: 'uid_secret_4',
                preferred_time_slot: 'Flexible / Any time',
                preferred_car: 'GT3',
                preferred_class: 'GT3',
                status: 'Team Assigned',
                created_at: '2026-12-22T12:00:00Z'
            }
        ];

        const activeOnly = api.filterAndSortRegistrations(syntheticRegs, { status: 'ALL_ACTIVE', sortBy: 'driver_asc' });
        assert.strictEqual(activeOnly.length, 3);
        assert(!activeOnly.some(r => r.driver_name === 'Withdrawn Driver'));
        assert.strictEqual(activeOnly[0].driver_name, 'Alex Driver');

        const gt3Only = api.filterAndSortRegistrations(syntheticRegs, { status: 'ALL_ACTIVE', carClass: 'GT3' });
        assert.strictEqual(gt3Only.length, 2);

        const discordMsg = api.formatDiscordInterestMessage({
            event: { name: 'Daytona 24', track: 'Daytona International Speedway', date: 'Jan 22-24' },
            registrations: syntheticRegs
        });
        assert(discordMsg.includes('TOTAL INTERESTED DRIVERS: 3'));
        assert(discordMsg.includes('TIME SLOT: Saturday Evening'));
        assert(discordMsg.includes('Matty Roberts (Ferrari 296 GT3)'));
        assert(discordMsg.includes('Martyn Cook (Porsche 963)'));
        assert(discordMsg.includes('Flexible availability: Alex Driver'));
        assert(discordMsg.includes('Alternative time-slot preferences: Matty Roberts (Sunday Daytime)'));
        assert(discordMsg.includes('Awaiting review: 2'));
        assert(!discordMsg.includes('Withdrawn Driver'));
        assert(!discordMsg.includes('PRIVATE NOTE SHOULD NOT APPEAR IN DISCORD'));
        assert(!discordMsg.includes('uid_secret_1'));

        const slotMsg = api.formatDiscordInterestMessage({
            event: { name: 'Daytona 24', track: 'Daytona International Speedway', date: 'Jan 22-24' },
            registrations: syntheticRegs,
            filterTimeSlot: 'Saturday Evening'
        });
        assert(slotMsg.includes('TOTAL INTERESTED DRIVERS: 2'));
        assert(!slotMsg.includes('Alex Driver'));
        passed++;
    }

    // 5. Static Security & Integration Checks
    {
        const rootDir = path.join(__dirname, '..');
        const interestJs = fs.readFileSync(path.join(rootDir, 'js', 'event-interest.js'), 'utf8');
        const eventsHtml = fs.readFileSync(path.join(rootDir, 'events.html'), 'utf8');
        const detailsHtml = fs.readFileSync(path.join(rootDir, 'events', 'details.html'), 'utf8');
        const adminHtml = fs.readFileSync(path.join(rootDir, 'admin.html'), 'utf8');
        const scriptJs = fs.readFileSync(path.join(rootDir, 'script.js'), 'utf8');

        assert(!/service_role/i.test(interestJs), 'Must not contain service_role key');
        assert(interestJs.includes('resolveVerifiedDriverForCurrentUser'), 'Must verify claimed driver from DB');
        assert(typeof api.initEventPageInterest === 'function', 'Must export initEventPageInterest');
        assert(typeof api.renderEventPageInterestSection === 'function', 'Must export renderEventPageInterestSection');
        assert(eventsHtml.includes('js/event-interest.js'), 'events.html must load event-interest.js');
        assert(detailsHtml.includes('event-details-register-btn'), 'events/details.html must have REGISTER INTEREST button');
        assert(!detailsHtml.includes('Open Driver Portal'), 'events/details.html must not send users to portal.html for registration');
        assert(scriptJs.includes('GridUpEventInterest.openModal'), 'script.js must wire Register Interest button');
        assert(adminHtml.includes('section-event-interest') && adminHtml.includes('copyDiscordInterest'), 'admin.html must include Special Event Interest & Discord generator');

        const eventsDir = path.join(rootDir, 'events');
        const eventPages = fs.readdirSync(eventsDir).filter(f => f.endsWith('.html'));
        assert(eventPages.length >= 28, 'Expected all event pages in events/');
        eventPages.forEach(file => {
            const content = fs.readFileSync(path.join(eventsDir, file), 'utf8');
            assert(content.includes('event-interest.js'), `${file} must load js/event-interest.js`);
            assert(content.includes('event-details-register-btn'), `${file} must include REGISTER INTEREST button`);
            assert(!content.includes('Open Driver Portal'), `${file} must not link to portal.html for registration`);
        });

        const portalHtml = fs.readFileSync(path.join(rootDir, 'portal.html'), 'utf8');
        assert(!portalHtml.includes('id="availability-grid"'), 'portal.html must not contain redundant availability-grid');
        assert(!portalHtml.includes('Upcoming Event Sign-ups'), 'portal.html must not contain Upcoming Event Sign-ups');
        assert(!portalHtml.includes('async function populateAvailability'), 'portal.html must not contain populateAvailability');
        assert(portalHtml.includes('EVENT_CAR_CATALOG'), 'portal.html must preserve EVENT_CAR_CATALOG for Team Builder');
        assert(portalHtml.includes('function getEventDurationHours'), 'portal.html must preserve getEventDurationHours');
        passed++;
    }

    console.log(`ALL ${passed} SPECIAL EVENT INTEREST TEST SUITES PASSED`);
}

runTests();

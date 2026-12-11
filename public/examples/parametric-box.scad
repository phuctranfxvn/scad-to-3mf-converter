// Parametric box with optional lid (example for SCAD → 3MF)

/* [Size] */
// Outer width (X), mm
width = 60; // [20:1:200]
// Outer depth (Y), mm
depth = 40; // [20:1:200]
// Outer height (Z), mm
height = 30; // [10:1:150]

/* [Walls] */
// Wall thickness, mm
wall = 2; // [0.8:0.2:6]
// Corner radius, mm
corner_radius = 4; // [0:0.5:20]

/* [Options] */
// Add a lid next to the box
with_lid = true;
// Label shape on the front
front_cutout = "slot"; // [none:None, slot:Slot, circle:Circle]
// Number of divider walls
dividers = 1; // [0, 1, 2, 3]

/* [Hidden] */
$fn = 48;
eps = 0.01;

module rounded_block(size, r) {
    if (r <= 0) cube(size);
    else
        hull()
            for (x = [r, size.x - r], y = [r, size.y - r])
                translate([x, y, 0]) cylinder(r = r, h = size.z);
}

module box() {
    difference() {
        rounded_block([width, depth, height], corner_radius);
        translate([wall, wall, wall])
            rounded_block([width - 2 * wall, depth - 2 * wall, height], max(corner_radius - wall, 0));
        if (front_cutout == "slot")
            translate([width / 2 - width / 6, -eps, height * 0.55])
                cube([width / 3, wall + 2 * eps, height * 0.2]);
        if (front_cutout == "circle")
            translate([width / 2, -eps, height * 0.6]) rotate([-90, 0, 0])
                cylinder(d = height * 0.3, h = wall + 2 * eps);
    }
    if (dividers > 0)
        for (i = [1 : dividers])
            translate([i * width / (dividers + 1) - wall / 2, wall - eps, 0])
                cube([wall, depth - 2 * wall + 2 * eps, height * 0.8]);
}

module lid() {
    rounded_block([width, depth, wall], corner_radius);
    translate([wall + 0.3, wall + 0.3, wall])
        rounded_block([width - 2 * wall - 0.6, depth - 2 * wall - 0.6, wall],
                      max(corner_radius - wall - 0.3, 0));
}

color("orange") box();
if (with_lid) color("steelblue") translate([0, depth + 10, 0]) lid();

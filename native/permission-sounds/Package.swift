// swift-tools-version: 5.9
import PackageDescription

// Permission's own player for Sounds (1.11.1).
//
// Same shape as native/permission-speech, for the same reason: `npx cap sync
// ios` SILENTLY DROPS any plugin that has no Package.swift. If this one were
// dropped the app would fall back to the web players, which is the 1.11.0
// behaviour that went quiet in the night, and nothing would say so. The build
// checks the generated SPM manifest for "PermissionSounds" and stops without it.
let package = Package(
    name: "PermissionSounds",
    platforms: [.iOS(.v15)],
    products: [
        .library(
            name: "PermissionSounds",
            targets: ["PermissionSoundsPlugin"])
    ],
    dependencies: [
        .package(url: "https://github.com/ionic-team/capacitor-swift-pm.git", from: "8.0.0")
    ],
    targets: [
        .target(
            name: "PermissionSoundsPlugin",
            dependencies: [
                .product(name: "Capacitor", package: "capacitor-swift-pm"),
                .product(name: "Cordova", package: "capacitor-swift-pm")
            ],
            path: "ios/Sources/PermissionSoundsPlugin")
    ]
)

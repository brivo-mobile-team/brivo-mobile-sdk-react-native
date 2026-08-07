//
//  BrivoReactNativeSdk.swift
//  brivo
//
//  Created by Adrian Somesan on 05.03.2025.
//

import Foundation
import BrivoCore
import BrivoOnAir
import BrivoAccess

@objc(BrivoSDKModule)
class BrivoSDKModule: RCTEventEmitter {

  @MainActor var cancellationTimer: Timer?

  override init() {
    super.init()
  }

  @objc(init:onSuccess:onFailed:)
  init(
    brivoConfigurationJson: String,
    onSuccess: @escaping RCTPromiseResolveBlock,
    onFailed: @escaping RCTPromiseRejectBlock
  ) {
    super.init()


    do {
      let configInput = try brivoConfigurationJson.decoded(as: BrivoConfigurationInput.self)

      let regionValue: Region = configInput.useEuRegion ? .eu : .us

      let brivoConfig = try BrivoSDKConfiguration.Builder(
        clientId: configInput.clientId,
        clientSecret: configInput.clientSecret,
        useSDKStorage: configInput.useSDKStorage
      )
        .region(regionValue)
        .shouldPromptForContinuation(true)
        .build()
      BrivoSDK.instance.configure(brivoConfiguration: brivoConfig)
      onSuccess("SDK initialized successful")
    } catch {
      let error = SdkError.missingBrivoSDKConfiguration
      onFailed(String(error.errorCode), error.localizedDescription, error)
    }
  }

  @objc(getVersion:reject:)
  func getVersion(_ resolve: @escaping RCTPromiseResolveBlock,
                  reject: @escaping RCTPromiseRejectBlock) {
    resolve(BrivoSDK.sdkVersion)
  }

  @objc(redeemPass:passCode:onSuccess:onFailed:)
  func redeemPass(_ passId: String,
                  passCode: String,
                  onSuccess resolve: @escaping RCTPromiseResolveBlock,
                  onFailed reject: @escaping RCTPromiseRejectBlock) {
    if passId.isEmpty {
      let error = SdkError.missingValidPassId
      reject(ConstantsForSDK.brivoSDKLoggerTag, error.localizedDescription, error)
      return
    }

    if passCode.isEmpty {
      let error = SdkError.missingValidPassCode
      reject(ConstantsForSDK.brivoSDKLoggerTag, error.localizedDescription, error)
      return
    }

    Task { @MainActor in
      do {
        let onAirResult = try await BrivoSDKOnAir.instance().redeemPass(passId: passId,
                                                                        passCode: passCode)
        switch onAirResult {
        case .success(let pass):
          resolve(Self.normalizingTokenKeys(pass?.asJsonString) ?? "")
        case .failure(let error):
          reject(
            ConstantsForSDK.brivoSDKLoggerTag,
            error.localizedDescription,
            error
          )
        }
      } catch {
        reject(
          ConstantsForSDK.brivoSDKLoggerTag,
          error.localizedDescription,
          error
        )
      }
    }
  }

  @objc(retrieveSDKLocallyStoredPasses:onFailed:)
  func retrieveSDKLocallyStoredPasses(
    _ resolve: @escaping RCTPromiseResolveBlock,
    onFailed reject: @escaping RCTPromiseRejectBlock
  ) {
    Task { @MainActor in
      do {
        let onAirResult = try await BrivoSDKOnAir.instance().retrieveSDKLocallyStoredPasses()
        switch onAirResult {
        case .success(let passes):
          // compactMap, not map-with-"": one pass that fails to encode would otherwise emit an
          // empty element and make the whole array invalid JSON, losing every other pass too.
          let jsonString = "[" + passes.compactMap {
            Self.normalizingTokenKeys($0.asJsonString)
          }.joined(separator: ",") + "]"
          resolve(jsonString)
        case .failure(let error):
          reject(
            ConstantsForSDK.brivoSDKLoggerTag,
            error.localizedDescription,
            error
          )
        }
      } catch {
        reject(
          ConstantsForSDK.brivoSDKLoggerTag,
          error.localizedDescription,
          error
        )
      }
    }
  }

  @objc(unlockAccessPoint:accessPointId:unlockStrategy:)
  func unlockAccessPoint(_ passId: String,
                         accessPointId: String,
                         unlockStrategy: String?) {
    let strategy: UnlockStrategy?
    if let token = unlockStrategy {
      guard let mapped = Self.unlockStrategyTokens[token] else {
        // Fail loud: an unknown token is a caller bug, not a silent fallback to default.
        sendEvent(withName: "UnlockAccessPointUpdate",
                  body: ["error": "Unknown unlockStrategy: \(token)"])
        return
      }
      strategy = mapped
    } else {
      strategy = nil
    }

    Task { @MainActor in
      let sdkAccess = BrivoSDKAccess.instance()
      sdkAccess.turnOnCentral()

      let stream = await sdkAccess.unlockAccessPoint(
        passId: passId,
        accessPointId: accessPointId,
        unlockStrategy: strategy,
        cancellationSignal: nil
      )
      do {
        for try await result in stream {
          if self.cancellationTimer == nil {
            self.cancellationTimer = Timer.scheduledTimer(
              withTimeInterval: ConstantsForSDK.cancelationTimerInterval,
              repeats: false
            ) { timer in
              self.sendEvent(
                withName: "UnlockAccessPointUpdate",
                body: "Open door time out"
              )
            }
          }
          switch result.accessPointCommunicationState {
          case .success:
            self.resetCancellationTimer()
            self.sendEvent(
              withName: "UnlockAccessPointUpdate",
              body: "Access point unlock successful"
            )

          case .shouldContinue:
            result.shouldContinue?(true)

          case .failed:
            self.resetCancellationTimer()
            self.sendEvent(
              withName: "UnlockAccessPointUpdate",
              body: [
                "error": result.error?.localizedDescription ?? "Unknown error"
              ]
            )
          case .scanning:
            self.sendEvent(
              withName: "UnlockAccessPointUpdate",
              body: "Scanning"
            )
          default:
            print("default")
          }
        }
      } catch {
        self.resetCancellationTimer()
        self.sendEvent(
          withName: "UnlockAccessPointUpdate",
          body: [
            "error": error.localizedDescription
          ]
        )
      }
    }
  }

  @objc(refreshPass:onSuccess:onFailed:)
  func refreshPass(
    _ brivoTokensJSON: String,
    onSuccess resolve: @escaping RCTPromiseResolveBlock,
    onFailed reject: @escaping RCTPromiseRejectBlock
  ) {

    do {
      guard let jsonData = brivoTokensJSON.data(using: .utf8) else {
        throw SdkError.invalidJSON
      }

      guard let object = try JSONSerialization.jsonObject(
        with: jsonData,
        options: []
      ) as? [String: Any] else {
        throw SdkError.invalidJSON
      }

      // camelCase is canonical; snake_case is still accepted from the raw SDK >= 3.3.0 shape.
      let accessToken = (object["accessToken"] ?? object["access_token"]) as? String
      let refreshToken = (object["refreshToken"] ?? object["refresh_token"]) as? String

      guard let accessToken = accessToken else {
        throw SdkError.missingTokensInJSON(receivedKeys: object.keys.sorted())
      }

      let brivoTokens = BrivoTokens(
        accessToken: accessToken,
        refreshToken: refreshToken
      )

      Task { @MainActor in
        do {
          let result = try await BrivoSDKOnAir.instance().refreshPass(brivoTokens: brivoTokens)
          switch result {
          case .success(let pass):
            if let pass = pass {
              resolve(Self.normalizingTokenKeys(pass.asJsonString))
            } else {
              resolve("")
            }
          case .failure(let error):
            throw SdkError.refreshError(error)
          }
        } catch {
          reject(ConstantsForSDK.brivoSDKLoggerTag, error.localizedDescription, error)
        }
      }
    } catch {
        let sdkError: SdkError
        switch error {
        case SdkError.invalidJSON:
            sdkError = .failedToParseJSON
        // Without this case it falls to `default` and is misreported as "Failed to parse JSON".
        case SdkError.missingTokensInJSON(let receivedKeys):
            sdkError = .missingTokensInJSON(receivedKeys: receivedKeys)
        case SdkError.missingTokens:
            sdkError = .missingTokensInJSON(receivedKeys: [])
        case SdkError.failedToCreateBrivoTokens:
            sdkError = .failedToCreateBrivoTokens
        case SdkError.refreshError(let brivoError):
            sdkError = .refreshError(brivoError)
        default:
            sdkError = .failedToParseJSON
        }
        reject(ConstantsForSDK.brivoSDKLoggerTag, sdkError.localizedDescription, sdkError)
    }
  }

  @objc(unlockNearestAccessPoint)
  func unlockNearestAccessPoint() {

    Task { @MainActor in
      let sdkAccess = BrivoSDKAccess.instance()
      sdkAccess.turnOnCentral()

      let stream = await sdkAccess.unlockNearestBLEAccessPoint(cancellationSignal: nil)
      do {
        for try await result in stream {
          if self.cancellationTimer == nil {
            self.cancellationTimer = Timer.scheduledTimer(
              withTimeInterval: ConstantsForSDK.cancelationTimerInterval,
              repeats: false
            ) { timer in
              self.sendEvent(
                withName: "UnlockNearestAccessPointUpdate",
                body: "Open door time out"
              )
            }
          }

          switch result.accessPointCommunicationState {
          case .success:
            self.resetCancellationTimer()
            self.sendEvent(
              withName: "UnlockNearestAccessPointUpdate",
              body: "Access point unlock successful"
            )
            return
          case .shouldContinue:
            result.shouldContinue?(true)
          case .failed:
            self.resetCancellationTimer()
            self.sendEvent(
              withName: "UnlockNearestAccessPointUpdate",
              body: [
                "error": result.error?.localizedDescription ?? "Unknown error"
              ]
            )
            return
          case .scanning:
            self.sendEvent(
              withName: "UnlockNearestAccessPointUpdate",
              body: "Scanning"
            )
          default:
            print("default")
          }
        }
      } catch {
        self.resetCancellationTimer()
        self.sendEvent(withName: "UnlockNearestAccessPointUpdate", body: [
          "error": error.localizedDescription
        ])
      }
    }
  }

  // MARK: - Private

  /// Single source of truth mapping the wire token (exported to JS via
  /// `constantsToExport`) to the native `UnlockStrategy`. JS never hardcodes
  /// the token — it reads it from `BrivoSDKModule.getConstants().UnlockStrategy`.
  private static let unlockStrategyTokens: [String: UnlockStrategy] = [
    "ForceInternetUnlockForBrivoDoors": .forceInternetUnlockforBrivoDoors
  ]

  @MainActor private func resetCancellationTimer() {
    self.cancellationTimer?.invalidate()
    self.cancellationTimer = nil
  }

  // MARK: - Cross-platform payload normalization

  /// Rewrites the SDK's snake_case token keys to camelCase, which is what the Android bridge emits.
  ///
  /// Done here, not in the SDK: the SDK's encoder is shared with pass persistence
  /// (`BrivoPassStorageService.addPass`), so changing its `CodingKeys` would alter the stored
  /// format and would also change the payload for native integrators who don't have this problem.
  ///
  /// Returns the input unchanged on any parse failure, so it can never make a payload worse.
  private static func normalizingTokenKeys(_ json: String?) -> String? {
    guard let json,
          let data = json.data(using: .utf8),
          let parsed = try? JSONSerialization.jsonObject(with: data),
          let normalized = try? JSONSerialization.data(withJSONObject: camelCasingTokenKeys(in: parsed))
    else { return json }
    return String(data: normalized, encoding: .utf8) ?? json
  }

  /// Recursive so a nesting or array-shape change in the pass model can't bypass the rename.
  private static func camelCasingTokenKeys(in value: Any) -> Any {
    if let dictionary = value as? [String: Any] {
      var result = [String: Any](minimumCapacity: dictionary.count)
      for (key, nested) in dictionary {
        let mapped: String
        switch key {
        case "access_token": mapped = "accessToken"
        case "refresh_token": mapped = "refreshToken"
        default: mapped = key
        }
        result[mapped] = camelCasingTokenKeys(in: nested)
      }
      return result
    }
    if let array = value as? [Any] {
      return array.map { camelCasingTokenKeys(in: $0) }
    }
    return value
  }

  // MARK: - RCTBridge

  @objc override static func requiresMainQueueSetup() -> Bool {
    return true
  }

  /// Exposes the recognized unlock-strategy tokens to JS as
  /// `BrivoSDKModule.UnlockStrategy`, so callers reference them by name
  /// instead of hardcoding the wire string.
  @objc override func constantsToExport() -> [AnyHashable: Any]! {
    let tokens = Dictionary(uniqueKeysWithValues: Self.unlockStrategyTokens.keys.map { ($0, $0) })
    return ["UnlockStrategy": tokens]
  }

  @objc override func supportedEvents() -> [String]! {
    return ["UnlockAccessPointUpdate", "UnlockNearestAccessPointUpdate"]
  }
}

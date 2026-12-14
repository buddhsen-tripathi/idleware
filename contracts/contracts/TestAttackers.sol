// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

interface IEscrow {
    function fundJob(bytes32, address[] calldata, uint32, uint256, bytes32, uint64) external payable;
    function settle(bytes32, uint32[] calldata, bytes32) external;
    function withdraw() external;
}

/// @dev Test-only: tries to re-enter withdraw() from its receive hook.
contract ReentrantRequester {
    IEscrow public escrow;
    uint256 public reentryAttempts;
    bool public reentrySucceeded;

    constructor(IEscrow _escrow) {
        escrow = _escrow;
    }

    function fund(bytes32 jobId, address[] calldata providers, uint32 rows, uint256 unitPrice) external payable {
        escrow.fundJob{value: msg.value}(jobId, providers, rows, unitPrice, bytes32(0), 600);
    }

    function settle(bytes32 jobId, uint32[] calldata counts) external {
        escrow.settle(jobId, counts, bytes32(0));
    }

    function withdraw() external {
        escrow.withdraw();
    }

    receive() external payable {
        reentryAttempts++;
        try escrow.withdraw() {
            reentrySucceeded = true;
        } catch {}
    }
}

/// @dev Test-only: refuses ETH, so withdraw() must revert and keep the credit.
contract RejectingRequester {
    IEscrow public escrow;

    constructor(IEscrow _escrow) {
        escrow = _escrow;
    }

    function fund(bytes32 jobId, address[] calldata providers, uint32 rows, uint256 unitPrice) external payable {
        escrow.fundJob{value: msg.value}(jobId, providers, rows, unitPrice, bytes32(0), 600);
    }

    function settle(bytes32 jobId, uint32[] calldata counts) external {
        escrow.settle(jobId, counts, bytes32(0));
    }

    function withdraw() external {
        escrow.withdraw();
    }
}
